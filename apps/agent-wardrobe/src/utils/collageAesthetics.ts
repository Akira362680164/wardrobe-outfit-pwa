/**
 * Visual composition metrics for the mask-aware collage optimizer.
 *
 * Visibility hard thresholds live in the optimizer; this module scores what
 * happens after those thresholds are satisfied: size fidelity relative to the
 * approved/measurement-aware base layout, natural light overlap inside
 * garment groups, compact cross-group adjacency (upper/lower, bag bridge,
 * shoes at hem), and a saturated key-region penalty. All silhouette overlap
 * and gap measurements use the actual alpha masks through the final transform.
 */
import {
  BOARD_WIDTH,
  COLLAGE_VISIBILITY_TARGETS,
  prepareAlphaMask,
  renderGeometryFor,
  resolveItemAlphaMask,
  type LayoutVisibilityResult,
  type PreparedAlphaMask,
  type RenderGeometry,
  type VisibilityItem,
  type VisibilityPlacement,
} from './collageAlpha';

export interface AestheticContext {
  roles: readonly string[];
  orderedUpper: readonly number[];
  orderedLower: readonly number[];
  onePieces: readonly number[];
  bagIndices: readonly number[];
  bagPlans: ReadonlyMap<number, { sizeClass?: string; layoutMode?: string }>;
  basePlacements: readonly VisibilityPlacement[];
}

export interface GapMetric {
  name: string;
  gapPx: number;
  gapWidthFrac: number;
  targetWidthFrac: number;
  overlap: number;
  penalty: number;
}

export interface AestheticsMetrics {
  score: number;
  sizePenalty: number;
  relativeSizePenalty: number;
  upperOverlapPenalty: number;
  lowerOverlapPenalty: number;
  connectivityPenalty: number;
  crossGapPenalty: number;
  keyPenalty: number;
  accessoryPenalty: number;
  lowerLinkPenalty: number;
  shoeLinkPenalty: number;
  aspectPenalty: number;
  upperScaleMedian: number;
  linkedLowerTargetScale: number;
  shoeTargetScale: number;
  lowerScaleRatios: Record<number, number>;
  shoeScaleRatios: Record<number, number>;
  upperPairOverlaps: number[];
  upperMaxOverlaps: number[];
  upperComponents: number;
  lowerPairOverlaps: number[];
  gaps: GapMetric[];
  sizeScaleRatios: Record<number, number>;
}

interface Shape {
  index: number;
  item: VisibilityItem;
  placement: VisibilityPlacement;
  prepared: PreparedAlphaMask;
  geom: RenderGeometry;
  areaPx: number;
  cellAreaPx: number;
  boundary: Float32Array; // x,y pairs in board pixels
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PairOverlap {
  overlapSmall: number;
  overlapLarge: number;
  intersectionPx: number;
}

const SIZE_BAND_MAIN: readonly [number, number] = [0.15, 0.30];
const SIZE_BAND_LOWER: readonly [number, number] = [0.12, 0.42];

function buildShape(
  item: VisibilityItem,
  placement: VisibilityPlacement,
  index: number,
): Shape | undefined {
  if (!placement || item.hasImage === false) return undefined;
  if (![placement.x, placement.y, placement.w, placement.h].every(Number.isFinite)) return undefined;
  if (placement.w <= 0 || placement.h <= 0) return undefined;
  const geom = renderGeometryFor(item, placement);
  if (!geom) return undefined;
  const resolved = resolveItemAlphaMask(item);
  const prepared = prepareAlphaMask(resolved.mask);
  if (prepared.total === 0) return undefined;
  const cellAreaPx = (geom.dw * geom.dh) / (prepared.size * prepared.size);
  const areaPx = prepared.total * cellAreaPx;
  const boundary = new Float32Array(prepared.boundaryTotal * 2);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let k = 0; k < prepared.boundaryTotal; k += 1) {
    const lx = (prepared.boundaryUs[k]! - 0.5) * geom.dw;
    const ly = (prepared.boundaryVs[k]! - 0.5) * geom.dh;
    const bx = geom.cx + geom.cos * lx - geom.sin * ly;
    const by = geom.cy + geom.sin * lx + geom.cos * ly;
    boundary[k * 2] = bx;
    boundary[k * 2 + 1] = by;
    if (bx < minX) minX = bx;
    if (bx > maxX) maxX = bx;
    if (by < minY) minY = by;
    if (by > maxY) maxY = by;
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return undefined;
  return { index, item, placement, prepared, geom, areaPx, cellAreaPx, boundary, minX, minY, maxX, maxY };
}

function aabbGapPx(a: Shape, b: Shape): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

function maskPointAt(shape: Shape, bx: number, by: number): boolean {
  const g = shape.geom;
  const dx = bx - g.cx;
  const dy = by - g.cy;
  const lx = g.cos * dx + g.sin * dy;
  const ly = -g.sin * dx + g.cos * dy;
  const u = 0.5 + lx * g.invDw;
  const v = 0.5 + ly * g.invDh;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
  const size = shape.prepared.size;
  const gx = Math.min(size - 1, (u * size) | 0);
  const gy = Math.min(size - 1, (v * size) | 0);
  return (shape.prepared.data[gy * size + gx] ?? 0) > 0;
}

function computePairOverlap(small: Shape, large: Shape): PairOverlap {
  const { us, vs, total } = small.prepared;
  const g = small.geom;
  let hits = 0;
  for (let c = 0; c < total; c += 1) {
    const lx = (us[c]! - 0.5) * g.dw;
    const ly = (vs[c]! - 0.5) * g.dh;
    const bx = g.cx + g.cos * lx - g.sin * ly;
    const by = g.cy + g.sin * lx + g.cos * ly;
    if (maskPointAt(large, bx, by)) hits += 1;
  }
  const intersectionPx = hits * small.cellAreaPx;
  return {
    overlapSmall: hits / Math.max(1, total),
    overlapLarge: Math.min(1, intersectionPx / Math.max(0.0001, large.areaPx)),
    intersectionPx,
  };
}

function boundaryMinDistancePx(a: Shape, b: Shape): number {
  const na = a.prepared.boundaryTotal;
  const nb = b.prepared.boundaryTotal;
  if (!na || !nb) return aabbGapPx(a, b);
  let best = Infinity;
  for (let i = 0; i < na; i += 1) {
    const ax = a.boundary[i * 2]!;
    const ay = a.boundary[i * 2 + 1]!;
    for (let j = 0; j < nb; j += 1) {
      const dx = ax - b.boundary[j * 2]!;
      const dy = ay - b.boundary[j * 2 + 1]!;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
  }
  return Number.isFinite(best) ? Math.sqrt(best) : aabbGapPx(a, b);
}

function overlapBandPenalty(value: number, band: readonly [number, number], excessLimit?: number): number {
  if (value < band[0]) {
    const deficit = (band[0] - value) / band[0];
    return 0.85 * deficit * deficit;
  }
  const high = excessLimit ?? band[1] + 0.04;
  if (value > high) {
    const excess = (value - high) / Math.max(0.05, high);
    return 1.0 * excess * excess;
  }
  return 0;
}

function connectedComponents(indices: readonly number[], edges: Array<{ a: number; b: number; overlap: number }>): number {
  if (indices.length <= 1) return indices.length;
  const parent = new Map<number, number>();
  for (const idx of indices) parent.set(idx, idx);
  const find = (x: number): number => {
    let cur = x;
    while (parent.get(cur) !== cur) cur = parent.get(cur)!;
    let root = cur;
    cur = x;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const edge of edges) {
    if (edge.overlap >= 0.025) union(edge.a, edge.b);
  }
  const roots = new Set(indices.map((idx) => find(idx)));
  return roots.size;
}

function robustMedian(values: readonly number[]): number {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Evaluate composition aesthetics for the current placements.
 * Visibility stats are optional; when omitted the visibility-specific soft
 * penalties (key region/accessories) are skipped.
 */
export function evaluateCollageAesthetics(
  items: readonly VisibilityItem[],
  placements: readonly (VisibilityPlacement | undefined)[],
  ctx: AestheticContext,
  visibility?: LayoutVisibilityResult,
): AestheticsMetrics {
  const shapes = new Array<Shape | undefined>(items.length);
  for (let i = 0; i < items.length; i += 1) {
    const placement = placements[i];
    if (!placement) continue;
    shapes[i] = buildShape(items[i]!, placement, i);
  }
  const shapeAt = (i: number) => shapes[i];
  const overlapCache = new Map<string, PairOverlap>();
  const pairOverlap = (a: Shape, b: Shape): PairOverlap => {
    const [small, large] = a.areaPx <= b.areaPx ? [a, b] : [b, a];
    const key = `${small.index}:${large.index}`;
    const cached = overlapCache.get(key);
    if (cached) return cached;
    const result = computePairOverlap(small, large);
    overlapCache.set(key, result);
    return result;
  };

  // ---- Size fidelity relative to the approved/measurement-aware base ----
  const linearScaleRatio = (p: VisibilityPlacement, b: VisibilityPlacement) =>
    Math.sqrt((p.w * p.h) / Math.max(0.0001, b.w * b.h));
  const upperScales = ctx.orderedUpper.flatMap((idx) => {
    const shape = shapeAt(idx);
    const base = ctx.basePlacements[idx];
    return shape && base ? [linearScaleRatio(shape.placement, base)] : [];
  });
  const upperScaleMedian = robustMedian(upperScales);
  // Linked-body items (pants/skirts/dresses) follow the robust median scale
  // of the actual placed upper layers relative to the unscaled reference.
  // Bounded away from 0 so long pants never collapse into shorts/accessories.
  const linkedLowerTargetScale = Math.min(1, Math.max(0.58, upperScaleMedian));
  const shoeTargetScale = Math.min(1, Math.max(0.72, 0.35 + 0.65 * linkedLowerTargetScale));
  const linkedBodyIndices = new Set([...ctx.orderedLower, ...ctx.onePieces]);
  const lowerScaleRatios: Record<number, number> = {};
  const shoeScaleRatios: Record<number, number> = {};
  let lowerLinkPenalty = 0;
  let shoeLinkPenalty = 0;
  let aspectPenalty = 0;
  let sizePenalty = 0;
  let relativeSizePenalty = 0;
  const sizeScaleRatios: Record<number, number> = {};
  for (let i = 0; i < items.length; i += 1) {
    const shape = shapeAt(i);
    const base = ctx.basePlacements[i];
    if (!shape || !base) continue;
    const role = ctx.roles[i]!;
    if (role === 'bag' || role === 'accessory' || role === 'hat' || role === 'other') {
      if (role === 'bag') {
        const scale = Math.sqrt((shape.placement.w * shape.placement.h) / Math.max(0.0001, base.w * base.h));
        if (Math.abs(scale - 1) > 0.01) sizePenalty += Math.abs(scale - 1) * 8;
      }
      continue;
    }
    const ratio = linearScaleRatio(shape.placement, base);
    sizeScaleRatios[i] = ratio;
    if (!ctx.bagIndices.includes(i) && role !== 'shoes') {
      const baseAspect = base.w / Math.max(0.0001, base.h);
      const newAspect = shape.placement.w / Math.max(0.0001, shape.placement.h);
      const aspectLog = Math.log(newAspect / baseAspect);
      aspectPenalty += aspectLog * aspectLog * 5;
    }
    if (linkedBodyIndices.has(i)) {
      lowerScaleRatios[i] = ratio;
      const deviation = ratio - linkedLowerTargetScale;
      lowerLinkPenalty += deviation * deviation * 28;
      // Never collapse a lower piece into a tiny accessory or stretch it into
      // an unusable strip; normal linked layouts stay inside [0.58, 1.0].
      if (ratio < 0.52) lowerLinkPenalty += (0.52 - ratio) ** 2 * 32;
      if (ratio > 1.18) lowerLinkPenalty += (ratio - 1.18) ** 2 * 32;
      continue;
    }
    if (role === 'shoes') {
      shoeScaleRatios[i] = ratio;
      const deviation = ratio - shoeTargetScale;
      shoeLinkPenalty += deviation * deviation * 10;
    }
    if (ratio < 1) {
      const shrink = 1 - ratio;
      sizePenalty += shrink * shrink * 4.6;
    } else {
      const grow = ratio - 1;
      sizePenalty += grow * grow * 2.6;
    }
  }
  // Preserve measured/approved relative scale within upper layers: outer
  // normally stays slightly larger than mid, inner smaller, unless the base
  // measurements themselves dictate otherwise.
  const upperOrder = ctx.orderedUpper;
  for (let a = 0; a < upperOrder.length; a += 1) {
    for (let b = a + 1; b < upperOrder.length; b += 1) {
      const ia = upperOrder[a]!;
      const ib = upperOrder[b]!;
      const sa = sizeScaleRatios[ia];
      const sb = sizeScaleRatios[ib];
      if (sa === undefined || sb === undefined) continue;
      const ratio = sa / Math.max(0.05, sb);
      if (ratio < 1) {
        const deficit = Math.log(1 / ratio);
        relativeSizePenalty += deficit * deficit * 6.5;
      } else {
        relativeSizePenalty += Math.log(ratio) ** 2 * 0.8;
      }
    }
  }
  // Double lowers (pants/skirt + leggings) scale as one consistent group.
  const lowerRatios = ctx.orderedLower.flatMap((idx) => {
    const ratio = lowerScaleRatios[idx];
    return ratio === undefined ? [] : [ratio];
  });
  for (let a = 0; a < lowerRatios.length; a += 1) {
    for (let b = a + 1; b < lowerRatios.length; b += 1) {
      const spread = Math.log(lowerRatios[a]! / Math.max(0.05, lowerRatios[b]!));
      lowerLinkPenalty += spread * spread * 24;
    }
  }

  // ---- Same-group light overlap + connectedness ----
  let upperOverlapPenalty = 0;
  const upperPairOverlaps: number[] = [];
  const upperMaxOverlaps: number[] = [];
  let upperComponents = 0;
  const upperCluster = [...new Set([...ctx.orderedUpper, ...ctx.onePieces])];
  if (upperCluster.length >= 2) {
    const maxOverlap = new Map<number, number>();
    const edges: Array<{ a: number; b: number; overlap: number }> = [];
    for (let a = 0; a < upperCluster.length; a += 1) {
      for (let b = a + 1; b < upperCluster.length; b += 1) {
        const ia = upperCluster[a]!;
        const ib = upperCluster[b]!;
        const sha = shapeAt(ia);
        const shb = shapeAt(ib);
        if (!sha || !shb) continue;
        const ov = pairOverlap(sha, shb);
        upperPairOverlaps.push(ov.overlapSmall);
        edges.push({ a: ia, b: ib, overlap: ov.overlapSmall });
        maxOverlap.set(ia, Math.max(maxOverlap.get(ia) ?? 0, ov.overlapSmall));
        maxOverlap.set(ib, Math.max(maxOverlap.get(ib) ?? 0, ov.overlapSmall));
      }
    }
    for (const idx of upperCluster) {
      if (!shapeAt(idx)) continue;
      const value = maxOverlap.get(idx) ?? 0;
      upperMaxOverlaps.push(value);
      upperOverlapPenalty += overlapBandPenalty(value, SIZE_BAND_MAIN);
      if (value > 0.34) {
        const excess = (value - 0.34) / 0.34;
        upperOverlapPenalty += excess * excess * 0.8;
      }
    }
    upperComponents = connectedComponents(upperCluster.filter((idx) => shapeAt(idx)), edges);
  }

  let lowerOverlapPenalty = 0;
  const lowerPairOverlaps: number[] = [];
  if (ctx.orderedLower.length >= 2) {
    const maxOverlap = new Map<number, number>();
    const edges: Array<{ a: number; b: number; overlap: number }> = [];
    const lowers = ctx.orderedLower;
    for (let a = 0; a < lowers.length; a += 1) {
      for (let b = a + 1; b < lowers.length; b += 1) {
        const ia = lowers[a]!;
        const ib = lowers[b]!;
        const sha = shapeAt(ia);
        const shb = shapeAt(ib);
        if (!sha || !shb) continue;
        const ov = pairOverlap(sha, shb);
        lowerPairOverlaps.push(ov.overlapSmall);
        edges.push({ a: ia, b: ib, overlap: ov.overlapSmall });
        maxOverlap.set(ia, Math.max(maxOverlap.get(ia) ?? 0, ov.overlapSmall));
        maxOverlap.set(ib, Math.max(maxOverlap.get(ib) ?? 0, ov.overlapSmall));
      }
    }
    for (const idx of lowers) {
      if (!shapeAt(idx)) continue;
      const value = maxOverlap.get(idx) ?? 0;
      lowerOverlapPenalty += overlapBandPenalty(value, SIZE_BAND_LOWER);
    }
  }
  const lowerComponents = ctx.orderedLower.length >= 2
    ? connectedComponents(
        ctx.orderedLower.filter((idx) => shapeAt(idx)),
        ctx.orderedLower.flatMap((a, ai) => ctx.orderedLower.slice(ai + 1).map((b) => {
          const sha = shapeAt(a);
          const shb = shapeAt(b);
          return sha && shb ? { a, b, overlap: pairOverlap(sha, shb).overlapSmall } : { a, b, overlap: 0 };
        })),
      )
    : 0;
  const connectivityPenalty = (upperComponents > 1 ? upperComponents - 1 : 0) * 0.7
    + (lowerComponents > 1 ? lowerComponents - 1 : 0) * 0.7;

  // ---- Cross-group adjacency / compactness ----
  const gaps: GapMetric[] = [];
  let crossGapPenalty = 0;
  const gapWeight = 1.3;
  const groupGap = (indicesA: readonly number[], indicesB: readonly number[]): { gapPx: number; overlap: number } | undefined => {
    const as = indicesA.map(shapeAt).filter((s): s is Shape => Boolean(s));
    const bs = indicesB.map(shapeAt).filter((s): s is Shape => Boolean(s));
    if (!as.length || !bs.length) return undefined;
    const pairs: Array<{ a: Shape; b: Shape; boxGap: number }> = [];
    for (const a of as) {
      for (const b of bs) {
        if (a.index === b.index) continue;
        pairs.push({ a, b, boxGap: aabbGapPx(a, b) });
      }
    }
    if (!pairs.length) return undefined;
    pairs.sort((p, q) => p.boxGap - q.boxGap);
    let bestGap = Infinity;
    let bestOverlap = 0;
    const maxBoxForDetail = BOARD_WIDTH * 0.12;
    for (const pair of pairs) {
      if (pair.boxGap >= bestGap) break;
      let gap: number;
      let overlap = 0;
      if (pair.boxGap === 0) {
        const ov = pairOverlap(pair.a, pair.b);
        overlap = ov.overlapSmall;
        if (ov.intersectionPx > 0) {
          gap = 0;
        } else if (pair.boxGap <= maxBoxForDetail) {
          gap = boundaryMinDistancePx(pair.a, pair.b);
        } else {
          gap = pair.boxGap;
        }
      } else if (pair.boxGap <= maxBoxForDetail) {
        gap = boundaryMinDistancePx(pair.a, pair.b);
      } else {
        gap = pair.boxGap;
      }
      if (gap < bestGap) {
        bestGap = gap;
        bestOverlap = overlap;
      }
    }
    return Number.isFinite(bestGap) ? { gapPx: bestGap, overlap: bestOverlap } : undefined;
  };
  const addGap = (name: string, indicesA: readonly number[], indicesB: readonly number[], targetWidthFrac: number) => {
    if (!indicesA.length || !indicesB.length) return;
    const result = groupGap(indicesA, indicesB);
    if (!result) return;
    const gapWidthFrac = result.gapPx / BOARD_WIDTH;
    const deficit = Math.max(0, gapWidthFrac - targetWidthFrac);
    const rel = deficit / targetWidthFrac;
    const penalty = deficit > 0 ? gapWeight * Math.min(20, rel * rel) : 0;
    crossGapPenalty += penalty;
    gaps.push({ name, gapPx: result.gapPx, gapWidthFrac, targetWidthFrac, overlap: result.overlap, penalty });
  };

  const uppers = ctx.orderedUpper;
  const lowers = ctx.orderedLower;
  const dresses = ctx.onePieces;
  const shoes = ctx.roles.flatMap((role, idx) => (role === 'shoes' && shapeAt(idx) ? [idx] : []));
  const largeBags = ctx.bagIndices.filter((idx) => {
    const plan = ctx.bagPlans.get(idx);
    return plan?.sizeClass === 'large' || plan?.layoutMode === 'dedicated';
  });
  const smallBags = ctx.bagIndices.filter((idx) => {
    const plan = ctx.bagPlans.get(idx);
    return plan?.sizeClass === 'small' || plan?.layoutMode === 'accessory';
  });
  const mediumBags = ctx.bagIndices.filter((idx) => !largeBags.includes(idx) && !smallBags.includes(idx));
  const allMain = [...new Set([...uppers, ...lowers, ...dresses])];

  if (uppers.length && dresses.length) addGap('upper-dress', uppers, dresses, 0.03);
  if (dresses.length && lowers.length) addGap('dress-lower', dresses, lowers, 0.03);
  if (!largeBags.length) {
    if (uppers.length && lowers.length) addGap('upper-lower', uppers, lowers, 0.03);
  } else {
    for (const bagIdx of largeBags) {
      if (dresses.length) {
        // A dress/long one-piece is itself the central bridge; the large bag
        // only needs to sit close to that cluster (not necessarily both the
        // outer layers and the dress separately).
        addGap(`bag${bagIdx}-dress`, [bagIdx], dresses, 0.03);
        if (lowers.length) addGap(`bag${bagIdx}-lower`, [bagIdx], lowers, 0.03);
      } else {
        if (uppers.length) addGap(`bag${bagIdx}-upper`, [bagIdx], uppers, 0.03);
        if (lowers.length) addGap(`bag${bagIdx}-lower`, [bagIdx], lowers, 0.03);
      }
    }
  }
  for (const bagIdx of smallBags) {
    if (allMain.length) addGap(`smallbag${bagIdx}-main`, [bagIdx], allMain, 0.04);
  }
  for (const bagIdx of mediumBags) {
    if (allMain.length) addGap(`mediumbag${bagIdx}-main`, [bagIdx], allMain, 0.055);
  }
  if (shoes.length) {
    const ref = lowers.length ? lowers : dresses.length ? dresses : uppers.length ? uppers : [];
    addGap('shoes-lower', shoes, ref, 0.03);
  }

  // ---- Saturated key-region + accessory soft visibility ----
  let keyPenalty = 0;
  let accessoryPenalty = 0;
  if (visibility) {
    const keyTarget = COLLAGE_VISIBILITY_TARGETS.key;
    for (const [index, stat] of visibility.byIndex) {
      const role = ctx.roles[index]!;
      if (role === 'bag' || ['outer', 'top', 'one_piece', 'bottom', 'shoes'].includes(role)) {
        const deficit = Math.max(0, keyTarget - stat.keyVisibility);
        keyPenalty += deficit * deficit * 3.2;
      } else {
        const deficit = Math.max(0, COLLAGE_VISIBILITY_TARGETS.accessorySoft - stat.visibility);
        accessoryPenalty += deficit * deficit * 0.8;
      }
    }
  }

  const score = sizePenalty
    + relativeSizePenalty
    + lowerLinkPenalty
    + shoeLinkPenalty
    + aspectPenalty
    + upperOverlapPenalty
    + lowerOverlapPenalty
    + connectivityPenalty
    + crossGapPenalty
    + keyPenalty
    + accessoryPenalty;

  return {
    score,
    sizePenalty,
    relativeSizePenalty,
    upperOverlapPenalty,
    lowerOverlapPenalty,
    connectivityPenalty,
    crossGapPenalty,
    keyPenalty,
    accessoryPenalty,
    lowerLinkPenalty,
    shoeLinkPenalty,
    aspectPenalty,
    upperScaleMedian,
    linkedLowerTargetScale,
    shoeTargetScale,
    lowerScaleRatios,
    shoeScaleRatios,
    upperPairOverlaps,
    upperMaxOverlaps,
    upperComponents,
    lowerPairOverlaps,
    gaps,
    sizeScaleRatios,
  };
}
