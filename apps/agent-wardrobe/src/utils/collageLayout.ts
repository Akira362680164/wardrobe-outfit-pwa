import { solveCollageScene } from './collageScene';
import { roleForCategory, accessoryAnchor, type AccessoryAnchor } from './collageRoles';
export { roleForCategory, bodyZoneForItem } from './collageRoles';
export { solveCollageScene, type ScenePlan } from './collageScene';
import type { ImageRef } from '../contract';
import { measurementFrameScale, usableGarmentMeasurements } from './measurements';
import {
  BAG_BOARD_HEIGHT_PX,
  BAG_BOARD_WIDTH_PX,
  resolveBagLayout,
  type BagLayoutItem,
  type BagSizeClass,
  type ResolvedBagLayout,
} from './bagLayout';
import { optimizeCollageLayout } from './collageOptimizer';
import type { AlphaMask } from './collageAlpha';

export type CollageRole =
  | 'outer'
  | 'one_piece'
  | 'top'
  | 'bottom'
  | 'shoes'
  | 'bag'
  | 'hat'
  | 'accessory'
  | 'other';

export type LayoutLayerRole = 'shell' | 'outer' | 'mid' | 'base';
export type LayoutBodyZone =
  | 'head'
  | 'upper'
  | 'one_piece'
  | 'lower'
  | 'feet'
  | 'bag'
  | 'ear'
  | 'neck'
  | 'wrist'
  | 'waist'
  | 'chest'
  | 'other';

export interface ImageForegroundBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fillRatio?: number;
}

export interface LayoutItem {
  id?: string;
  category?: string;
  subcategory?: string;
  name?: string;
  notes?: string;
  measurements?: unknown;
  warmth?: number;
  layerRole?: LayoutLayerRole;
  layerOrder?: number;
  bodyZone?: LayoutBodyZone;
  foregroundBox?: ImageForegroundBox;
  /** Optional dense alpha-derived bag body box; falls back to foregroundBox. */
  bodyBox?: ImageForegroundBox;
  /** Pixel dimensions of the exact thumbUrl variant shown for this item. */
  imageWidth?: number;
  imageHeight?: number;
  /** Compatibility aliases for imageWidth/imageHeight. */
  width?: number;
  height?: number;
  /** Whether an actual image is present/displayed for this item. */
  hasImage?: boolean;
  /** Low-resolution normalized alpha occupancy mask decoded locally. */
  alphaMask?: AlphaMask & { box?: ImageForegroundBox };
}

export type CollageEmphasis = 'hero' | 'secondary' | 'accent';

export const COLLAGE_ASPECT_RATIO = 1.6;

interface CollageSlotTemplate {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  prefer: CollageRole[];
  emphasis: CollageEmphasis;
}

export interface CollagePlacement {
  itemIndex: number;
  slotIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  role: CollageRole;
  emphasis: CollageEmphasis;
}

const SHELL_OUTERWEAR = new Set([
  'overcoat',
  'trench_coat',
  'down_jacket',
  'padded_fleece',
  'fur',
  'cape',
  'hardshell',
  'softshell',
  'wind_shell',
  'insulated_jacket',
  'raincoat',
  'down_vest',
]);

const ROLE_RANK: Record<LayoutLayerRole, number> = {
  shell: 0,
  outer: 1,
  mid: 2,
  base: 3,
};

const ROLE_TO_SEMANTIC_RANK: Record<LayoutLayerRole, number> = {
  shell: 0,
  outer: 1.5,
  mid: 3,
  base: 5,
};

const UPPER_SUBCATEGORY_RANK: Record<string, number> = {
  // Rank 0: shell / weatherproof outermost
  hardshell: 0,
  raincoat: 0,
  wind_shell: 0,
  // Rank 1: heavy / structured outer
  overcoat: 1,
  trench_coat: 1,
  down_jacket: 1,
  fur: 1,
  cape: 1,
  padded_fleece: 1,
  insulated_jacket: 1,
  softshell: 1,
  // Rank 2: jacket / blazer outer
  suit_jacket: 2,
  blazer: 2,
  leather_jacket: 2,
  denim_jacket: 2,
  baseball_jacket: 2,
  bomber_jacket: 2,
  jacket: 2,
  // Rank 3: mid insulation / cardigan / fleece
  fleece_jacket: 3,
  down_vest: 3,
  cardigan: 3,
  hoodie_sweatshirt: 3,
  sweater_knit: 3,
  vest: 3,
  knit_vest: 3,
  // Rank 4: shirt / blouse / turtleneck
  shirt: 4,
  shirt_oxford: 4,
  shirt_dress: 4,
  shirt_flannel: 4,
  shirt_linen: 4,
  blouse: 4,
  knit_turtleneck: 4,
  polo: 4,
  // Rank 5: base layer / tee
  t_shirt: 5,
  base_layer: 5,
  sports_top: 5,
  camisole: 5,
  tank_top: 5,
  tube_top: 5,
};

const OUTER_CUE_RE = /外套|大衣|防风|厚|外穿|retro-?x|夹克|风衣/i;
const INNER_CUE_RE = /内搭|打底|贴身|r1|薄款|排汗|base\s*layer/i;

function heuristicUpperRank(item: LayoutItem): number {
  if (item.subcategory && Object.prototype.hasOwnProperty.call(UPPER_SUBCATEGORY_RANK, item.subcategory)) {
    return UPPER_SUBCATEGORY_RANK[item.subcategory]!;
  }
  const name = item.name ?? '';
  if (OUTER_CUE_RE.test(name)) return 2;
  if (INNER_CUE_RE.test(name)) return 5;
  return 4;
}

function nameCueRank(item: LayoutItem): number {
  const name = item.name ?? '';
  const isOuter = OUTER_CUE_RE.test(name);
  const isInner = INNER_CUE_RE.test(name);
  if (isOuter && !isInner) return 0;
  if (isInner && !isOuter) return 2;
  return 1;
}

function garmentLengthHint(item: LayoutItem): number {
  const m = usableGarmentMeasurements(item.measurements);
  return m?.dimensionsCm.garmentLength ?? -1;
}

function stableItemKey(item: LayoutItem): string {
  return `${item.id ?? ''}|${item.subcategory ?? ''}|${item.name ?? ''}`;
}

/** Deterministic outer -> inner ordering for upper-body garments.
 * Explicit layerOrder/layerRole always win; fallback uses subcategory rank,
 * garment cues/warmth/length, and a stable lexical key rather than itemIds order. */
export function sortUpperIndices(items: readonly LayoutItem[], indices: readonly number[]): number[] {
  const allHaveOrder = indices.length > 0 && indices.every((idx) => typeof items[idx]?.layerOrder === 'number');

  return [...indices].sort((aIdx, bIdx) => {
    const a = items[aIdx]!;
    const b = items[bIdx]!;

    if (allHaveOrder) {
      const aOrder = a.layerOrder!;
      const bOrder = b.layerOrder!;
      if (aOrder !== bOrder) return aOrder - bOrder;

      const aRole = a.layerRole ? ROLE_RANK[a.layerRole] : undefined;
      const bRole = b.layerRole ? ROLE_RANK[b.layerRole] : undefined;
      if (aRole !== undefined && bRole !== undefined && aRole !== bRole) {
        return aRole - bRole;
      }
    } else {
      const aSem = a.layerRole ? ROLE_TO_SEMANTIC_RANK[a.layerRole] : heuristicUpperRank(a);
      const bSem = b.layerRole ? ROLE_TO_SEMANTIC_RANK[b.layerRole] : heuristicUpperRank(b);
      if (aSem !== bSem) return aSem - bSem;

      const aOrder = typeof a.layerOrder === 'number' ? a.layerOrder : Number.POSITIVE_INFINITY;
      const bOrder = typeof b.layerOrder === 'number' ? b.layerOrder : Number.POSITIVE_INFINITY;
      if (aOrder !== bOrder) return aOrder - bOrder;
    }

    const aRank = heuristicUpperRank(a);
    const bRank = heuristicUpperRank(b);
    if (aRank !== bRank) return aRank - bRank;

    const aCue = nameCueRank(a);
    const bCue = nameCueRank(b);
    if (aCue !== bCue) return aCue - bCue;

    const aWarmth = typeof a.warmth === 'number' ? a.warmth : -1;
    const bWarmth = typeof b.warmth === 'number' ? b.warmth : -1;
    if (aWarmth !== bWarmth) return bWarmth - aWarmth;

    const aLen = garmentLengthHint(a);
    const bLen = garmentLengthHint(b);
    if (aLen !== bLen) return bLen - aLen;

    const keyCmp = stableItemKey(a).localeCompare(stableItemKey(b), 'zh-CN');
    if (keyCmp !== 0) return keyCmp;
    return aIdx - bIdx;
  });
}

const LEGGING_LIKE_SUBCATEGORIES = new Set([
  'leggings',
  'thermal_pants',
  'base_layer',
  'tights',
  'yoga_pants',
]);
const LEGGING_CUE_RE = /打底裤|紧身裤|秋裤|leggings?|tights|thermal\s*pants/i;

export function isLeggingLike(item: LayoutItem): boolean {
  const sub = item.subcategory ?? '';
  if (LEGGING_LIKE_SUBCATEGORIES.has(sub)) return true;
  if (item.category === 'pants' && LEGGING_CUE_RE.test(item.name ?? '')) return true;
  return false;
}

const LOWER_ROLE_RANK: Record<LayoutLayerRole, number> = {
  shell: 0,
  outer: 0,
  mid: 1,
  base: 2,
};

/** Deterministic lower-body ordering, outermost first.
 * Explicit layerOrder/layerRole win; otherwise skirts/outer trousers sit in
 * front of leggings/base thermal pants, then stable lexical identity. */
export function sortLowerIndices(items: readonly LayoutItem[], indices: readonly number[]): number[] {
  const allHaveOrder = indices.length > 0 && indices.every((idx) => typeof items[idx]?.layerOrder === 'number');
  const semantic = (idx: number) => {
    const item = items[idx]!;
    if (item.layerRole) return LOWER_ROLE_RANK[item.layerRole];
    if (item.category === 'skirts') return 0;
    if (isLeggingLike(item)) return 2;
    if (item.subcategory === 'denim_shorts' || item.subcategory === 'casual_shorts' || item.subcategory === 'sports_shorts') return 1.5;
    return 1;
  };
  return [...indices].sort((aIdx, bIdx) => {
    const a = items[aIdx]!;
    const b = items[bIdx]!;
    if (allHaveOrder) {
      const diff = (a.layerOrder ?? 0) - (b.layerOrder ?? 0);
      if (diff !== 0) return diff;
    } else {
      const aOrder = typeof a.layerOrder === 'number' ? a.layerOrder : Number.POSITIVE_INFINITY;
      const bOrder = typeof b.layerOrder === 'number' ? b.layerOrder : Number.POSITIVE_INFINITY;
      if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) return aOrder - bOrder;
      if (a.layerRole && b.layerRole && LOWER_ROLE_RANK[a.layerRole] !== LOWER_ROLE_RANK[b.layerRole]) {
        return LOWER_ROLE_RANK[a.layerRole] - LOWER_ROLE_RANK[b.layerRole];
      }
      const semDiff = semantic(aIdx) - semantic(bIdx);
      if (semDiff !== 0) return semDiff;
      if (Number.isFinite(aOrder) && Number.isFinite(bOrder) && aOrder !== bOrder) return aOrder - bOrder;
    }
    const keyCmp = stableItemKey(a).localeCompare(stableItemKey(b), 'zh-CN');
    if (keyCmp !== 0) return keyCmp;
    return aIdx - bIdx;
  });
}

/**
 * Approved visible-height / visible-width target ranges for actual subject
 * silhouette sizing on the 384x240 (16:10) reference board. Values are % of
 * board height (or width for shoes). Unknown image geometry keeps legacy
 * frame geometry instead of writing/assuming these defaults anywhere.
 */
export const COLLAGE_VISIBLE_TARGET_RANGES = {
  ordinaryOuterHeight: [65, 71],
  longCoatHeight: [76, 82],
  middleLayerHeight: [57, 62],
  innerTopHeight: [46, 53],
  fourLayerInnermostHeight: [42, 47],
  longPantsHeight: [73, 79],
  dressHeight: [73, 82],
  shortSkirtHeight: [36, 43],
  midiSkirtHeight: [58, 70],
  shoesWidth: [19, 29],
} as const;

export const MAX_FOREGROUND_COMPENSATION = 1.35;
const MIN_SILHOUETTE_SCALE = 0.68;

const LONG_COAT_SUBCATEGORIES = new Set([
  'overcoat',
  'trench_coat',
  'raincoat',
  'fur',
  'cape',
]);
const LONG_SKIRT_CUE = /长裙|及踝|拖地|\bmaxi\b|\blong\s*skirt\b/i;
const SHORT_SKIRT_CUE = /短裙|迷你裙|超短|\bmini\s*skirt\b/i;
const SHORT_PANTS_CUE = /短裤|热裤|\bshorts?\b/i;

function midOf(range: readonly [number, number]): number {
  return (range[0] + range[1]) / 2;
}

/** Visible subject sizing target for a garment. Returns height % for most
 * garments and width % for shoes; undefined means no geometry target. */
export function resolveVisibleTarget(
  item: LayoutItem,
  role: CollageRole,
  upperLayerIndex: number,
  upperCount: number,
): { axis: 'height' | 'width'; targetPct: number; min: number; max: number } | undefined {
  if (role === 'outer' || role === 'top') {
    const sub = item.subcategory ?? '';
    const name = item.name ?? '';
    const isLongOuter = role === 'outer' && !EXPLICIT_SHORT.test(name)
      && (LONG_COAT_SUBCATEGORIES.has(sub) || EXPLICIT_LONG.test(name));
    let target: number;
    let range: readonly [number, number];
    if (upperCount <= 1) {
      range = isLongOuter ? COLLAGE_VISIBLE_TARGET_RANGES.longCoatHeight : COLLAGE_VISIBLE_TARGET_RANGES.ordinaryOuterHeight;
      target = midOf(range);
    } else if (upperLayerIndex === 0) {
      range = isLongOuter ? COLLAGE_VISIBLE_TARGET_RANGES.longCoatHeight : COLLAGE_VISIBLE_TARGET_RANGES.ordinaryOuterHeight;
      target = midOf(range) * (isLongOuter ? 0.98 : 1);
    } else if (upperLayerIndex === upperCount - 1) {
      if (upperCount >= 4) {
        range = COLLAGE_VISIBLE_TARGET_RANGES.fourLayerInnermostHeight;
        target = midOf(range) * 1.05; // ~46% inside 42–47
      } else {
        range = COLLAGE_VISIBLE_TARGET_RANGES.innerTopHeight;
        target = midOf(range);
      }
    } else if (upperLayerIndex === 1) {
      range = COLLAGE_VISIBLE_TARGET_RANGES.middleLayerHeight;
      target = midOf(range);
    } else {
      // Intermediate layers in 4+ layer stacks interpolate between middle and innermost.
      const t = (upperLayerIndex - 1) / Math.max(1, upperCount - 2);
      const hi = midOf(COLLAGE_VISIBLE_TARGET_RANGES.middleLayerHeight);
      const lo = midOf(COLLAGE_VISIBLE_TARGET_RANGES.fourLayerInnermostHeight) * 1.05;
      target = hi + (lo - hi) * t;
      range = [Math.min(lo, hi), Math.max(lo, hi)];
    }
    return { axis: 'height', targetPct: target, min: range[0], max: range[1] };
  }
  if (role === 'one_piece') {
    const range = COLLAGE_VISIBLE_TARGET_RANGES.dressHeight;
    return { axis: 'height', targetPct: midOf(range), min: range[0], max: range[1] };
  }
  if (role === 'bottom') {
    const name = item.name ?? '';
    if (item.category === 'skirts') {
      if (SHORT_SKIRT_CUE.test(name) || item.subcategory === 'tutu_skirt') {
        const range = COLLAGE_VISIBLE_TARGET_RANGES.shortSkirtHeight;
        return { axis: 'height', targetPct: midOf(range), min: range[0], max: range[1] };
      }
      if (LONG_SKIRT_CUE.test(name)) {
        const range = COLLAGE_VISIBLE_TARGET_RANGES.dressHeight;
        return { axis: 'height', targetPct: (range[0] + range[1]) / 2 + 1, min: range[0], max: range[1] };
      }
      const range = COLLAGE_VISIBLE_TARGET_RANGES.midiSkirtHeight;
      return { axis: 'height', targetPct: midOf(range), min: range[0], max: range[1] };
    }
    if (item.category === 'pants' && (SHORT_PANTS_CUE.test(name) || (item.subcategory ?? '').includes('shorts'))) {
      return { axis: 'height', targetPct: 46, min: 38, max: 54 };
    }
    const range = COLLAGE_VISIBLE_TARGET_RANGES.longPantsHeight;
    return { axis: 'height', targetPct: midOf(range), min: range[0], max: range[1] };
  }
  if (role === 'shoes') {
    const sub = item.subcategory ?? '';
    const longBoot = ['long_boots', 'hiking_boots', 'rain_boots'].includes(sub);
    const range = COLLAGE_VISIBLE_TARGET_RANGES.shoesWidth;
    return { axis: 'width', targetPct: longBoot ? range[0] + 2 : midOf(range), min: range[0], max: range[1] };
  }
  return undefined;
}

const MAIN_GARMENT_ROLES = new Set<CollageRole>(['outer', 'top', 'one_piece', 'bottom']);
const GARMENT_ROLES_FOR_OCCLUSION = new Set<CollageRole>(['outer', 'top', 'one_piece', 'bottom', 'shoes']);

function asBagItem(item: LayoutItem): BagLayoutItem {
  return {
    id: item.id,
    category: item.category,
    subcategory: item.subcategory,
    name: item.name,
    notes: item.notes,
    measurements: item.measurements,
    foregroundBox: item.foregroundBox,
    bodyBox: item.bodyBox,
    imageWidth: item.imageWidth ?? item.width,
    imageHeight: item.imageHeight ?? item.height,
  };
}

/** Size/capacity/visual evidence OR an explicit known bag subtype (size →
 * capacity → fine subtype fallback). Only truly unknown bag categories keep
 * the legacy simple-layout slot; mini bags still require explicit mini
 * name/size/capacity evidence inside resolveBagLayout. */
function bagUsesResolverPolicy(layout: ResolvedBagLayout): boolean {
  // Explicit medium/large subtypes (backpack/daypack/hiking_backpack/tote/
  // crossbody/shoulder/duffel/suitcase/...) get their category-default policy
  // even without image metadata. Bare generic handbag/unknown categories keep
  // the old simple composition unless size/geometry/name evidence exists.
  return layout.hasEvidence || (layout.family !== 'unknown' && layout.family !== 'handbag');
}

function placeRotatedAtCenter(
  cx: number,
  cy: number,
  w: number,
  h: number,
  rot: number,
): { x: number; y: number; w: number; h: number; shrink: number } {
  const rad = Math.abs(rot) * Math.PI / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const box = (bw: number, bh: number) => ({
    w: c * bw + s * bh / COLLAGE_ASPECT_RATIO,
    h: c * bh + s * bw * COLLAGE_ASPECT_RATIO,
  });
  let fw = w;
  let fh = h;
  const first = box(fw, fh);
  const limit = 97.98;
  const k = Math.min(1, limit / first.w, limit / first.h);
  const shrink = k < 1 ? k : 1;
  if (k < 1) {
    fw = round2(fw * k);
    fh = round2(fh * k);
  }
  const aabb = box(fw, fh);
  const inset = 1.01;
  const minCx = inset + aabb.w / 2;
  const maxCx = 100 - inset - aabb.w / 2;
  const minCy = inset + aabb.h / 2;
  const maxCy = 100 - inset - aabb.h / 2;
  const ncx = maxCx >= minCx ? Math.min(maxCx, Math.max(minCx, cx)) : 50;
  const ncy = maxCy >= minCy ? Math.min(maxCy, Math.max(minCy, cy)) : 50;
  return {
    x: round2(ncx - fw / 2),
    y: round2(ncy - fh / 2),
    w: fw,
    h: fh,
    shrink,
  };
}

interface BagFrameGeometry {
  wPct: number;
  hPct: number;
  offsetXPct: number;
  offsetYPct: number;
  bodyWidthPct: number;
  bodyHeightPct: number;
}

/** Convert a resolved bag layout target into a uniform-scale frame. Width and
 * height always multiply by the same coefficient (no stretch), body box drives
 * scale, and full image frame (including handles/straps) stays intact. */
function bagFrameGeometry(layout: ResolvedBagLayout, item: LayoutItem, shrink = 1): BagFrameGeometry | null {
  const box = layout.renderBox;
  if (!(box.w > 0) || !(box.h > 0)) return null;
  const fg = usableForegroundBox(item.foregroundBox);
  const dims = imagePixelSize(item);
  let wPct: number;
  let hPct: number;
  if (dims) {
    const k = layout.primaryAxis === 'width'
      ? (layout.targetWidthPx * shrink) / (dims.width * box.w)
      : (layout.targetHeightPx * shrink) / (dims.height * box.h);
    wPct = (dims.width * k / BAG_BOARD_WIDTH_PX) * 100;
    hPct = (dims.height * k / BAG_BOARD_HEIGHT_PX) * 100;
  } else {
    const ratio = layout.shapeAspect / COLLAGE_ASPECT_RATIO;
    if (layout.primaryAxis === 'width') {
      wPct = ((layout.targetWidthPx * shrink) / (box.w * BAG_BOARD_WIDTH_PX)) * 100;
      hPct = wPct / ratio;
    } else {
      hPct = ((layout.targetHeightPx * shrink) / (box.h * BAG_BOARD_HEIGHT_PX)) * 100;
      wPct = hPct * ratio;
    }
  }
  if (![wPct, hPct].every((v) => Number.isFinite(v) && v > 0)) return null;
  const offsetXPct = (box.x + box.w / 2 - 0.5) * wPct;
  const offsetYPct = (box.y + box.h / 2 - 0.5) * hPct;
  const bodyWidthPct = fg ? layout.targetWidthPct * shrink : (box.w * wPct);
  const bodyHeightPct = fg ? layout.targetHeightPct * shrink : (box.h * hPct);
  return { wPct, hPct, offsetXPct, offsetYPct, bodyWidthPct, bodyHeightPct };
}

function placementRank(
  p: CollagePlacement,
  upperRankMap: Map<number, number>,
  lowerRankMap: Map<number, number>,
  bagRankMap: Map<number, number>,
): number {
  switch (p.role) {
    case 'outer': return 10 + (upperRankMap.get(p.itemIndex) ?? 0);
    case 'top': return 30 + (upperRankMap.get(p.itemIndex) ?? 0);
    case 'one_piece': return 36;
    case 'bottom': {
      const r = lowerRankMap.get(p.itemIndex) ?? 0;
      return r === 0 ? 22 : 17 + r;
    }
    case 'shoes': return 40;
    case 'other': return 44;
    case 'accessory': return 45;
    case 'hat': return 47;
    case 'bag': return 50 + (bagRankMap.get(p.itemIndex) ?? 0);
  }
}

function overlapRect(a: Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>, b: Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>): number {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

type Rect = Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>;

function isSockLike(item: LayoutItem): boolean {
  return item.category !== 'shoes' && (item.subcategory === 'socks' || item.subcategory === 'anklet' || item.subcategory === 'legwarmers');
}

function usableForegroundBox(box?: ImageForegroundBox): ImageForegroundBox | undefined {
  if (!box) return undefined;
  if (
    !Number.isFinite(box.x) || !Number.isFinite(box.y) ||
    !Number.isFinite(box.w) || !Number.isFinite(box.h) ||
    box.x < 0 || box.x > 1 || box.y < 0 || box.y > 1 ||
    box.w <= 0 || box.w > 1 || box.h <= 0 || box.h > 1
  ) {
    return undefined;
  }
  if (box.fillRatio !== undefined && (!Number.isFinite(box.fillRatio) || box.fillRatio <= 0 || box.fillRatio > 1)) {
    return undefined;
  }
  return box;
}

function imagePixelSize(item: LayoutItem): { width: number; height: number } | undefined {
  const width = item.imageWidth ?? item.width;
  const height = item.imageHeight ?? item.height;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return { width, height };
}

/**
 * Fit a placement to the actual subject silhouette using the foreground box.
 * The frame is scaled uniformly (never stretched), compensated for transparent
 * padding up to MAX_FOREGROUND_COMPENSATION, width-limited before height would
 * overflow wide sleeves, and re-centered so the visible subject (not the padded
 * frame) stays on the base visual anchor. Continuous over the whole fg range
 * (no 0.85 jump).
 */
function applySilhouetteFit(
  p: CollagePlacement,
  item: LayoutItem,
  target: { axis: 'height' | 'width'; targetPct: number },
  opts: { maxFrameWidthPct?: number; scaleMultiplier?: number; anchor?: { x: number; y: number } } = {},
): boolean {
  const fg = usableForegroundBox(item.foregroundBox);
  if (!fg) return false;
  const dims = imagePixelSize(item);
  const baseW = p.w;
  const baseH = p.h;
  if (baseW <= 0 || baseH <= 0) return false;
  const anchorX = opts.anchor?.x ?? p.x + p.w / 2;
  const anchorY = opts.anchor?.y ?? p.y + p.h / 2;
  const pixelAspect = dims ? dims.width / dims.height : undefined;
  // frame width% / frame height% so a contain-fit fills the frame exactly and
  // the real aspect ratio is preserved on the 16:10 board.
  const frameWOverH = pixelAspect !== undefined ? pixelAspect / COLLAGE_ASPECT_RATIO : baseW / baseH;
  const multiplier = Math.min(1.1, Math.max(0.88, opts.scaleMultiplier ?? 1));
  const desiredTarget = target.targetPct * multiplier;
  let ratio: number;
  if (target.axis === 'height') {
    const desiredH = desiredTarget / fg.h;
    ratio = desiredH / baseH;
  } else {
    const desiredW = desiredTarget / fg.w;
    ratio = desiredW / baseW;
  }
  const clamped = Math.min(MAX_FOREGROUND_COMPENSATION, Math.max(MIN_SILHOUETTE_SCALE, ratio));
  let w: number;
  let h: number;
  if (target.axis === 'height') {
    h = baseH * clamped;
    w = dims ? h * frameWOverH : baseW * clamped;
  } else {
    w = baseW * clamped;
    h = dims ? w / frameWOverH : baseH * clamped;
  }
  const maxW = opts.maxFrameWidthPct ?? 100;
  if (w > maxW) {
    const k = maxW / w;
    w *= k;
    h *= k;
  }
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  // Keep the visible subject at the base anchor/visual position, removing
  // off-center transparent padding bias.
  const subjectOffsetX = (fg.x + fg.w / 2 - 0.5) * w;
  const subjectOffsetY = (fg.y + fg.h / 2 - 0.5) * h;
  p.x = round2(anchorX - subjectOffsetX - w / 2);
  p.y = round2(anchorY - subjectOffsetY - h / 2);
  p.w = round2(w);
  p.h = round2(h);
  return true;
}

interface BagCandidateAnchor {
  xPct: number;
  yPct: number;
}

function bagCandidateAnchors(
  layout: ResolvedBagLayout,
  placements: readonly (CollagePlacement | undefined)[],
  orderedUpper: readonly number[],
  orderedLower: readonly number[],
): BagCandidateAnchor[] {
  const placed = placements.flatMap((p, i) => (p ? [{ p, i }] : []));
  const upperPlaced = orderedUpper.flatMap((i) => (placements[i] ? [{ p: placements[i]!, i }] : []));
  const lowerPlaced = orderedLower.flatMap((i) => (placements[i] ? [{ p: placements[i]!, i }] : []));
  const onePieces = placed.filter(({ p }) => p.role === 'one_piece');
  const outer = placed.find(({ p }) => p.role === 'outer');
  const primaryAnchor = outer?.p ?? upperPlaced[0]?.p ?? onePieces[0]?.p ?? lowerPlaced[0]?.p ?? placed[0]?.p;
  const anchors: BagCandidateAnchor[] = [];
  const push = (xPct: number, yPct: number) => {
    const x = Math.min(97, Math.max(3, xPct));
    const y = Math.min(97, Math.max(3, yPct));
    if (!anchors.some((a) => Math.abs(a.xPct - x) < 0.5 && Math.abs(a.yPct - y) < 0.5)) anchors.push({ xPct: x, yPct: y });
  };
  if (layout.layoutMode === 'dedicated') {
    const upperRight = upperPlaced.length
      ? Math.max(...upperPlaced.map(({ p }) => p.x + p.w))
      : onePieces.length ? Math.max(...onePieces.map(({ p }) => p.x + p.w)) : 0;
    const lowerLeft = lowerPlaced.length ? Math.min(...lowerPlaced.map(({ p }) => p.x)) : 100;
    const bodyH = layout.targetHeightPct;
    const bottomCenterY = 97 - Math.min(60, Math.max(4, bodyH)) / 2;
    const aisleCenter = lowerPlaced.length > 0 && lowerLeft > upperRight + 2
      ? (upperRight + lowerLeft) / 2
      : onePieces.length > 0
        ? Math.min(86, Math.max(60, Math.max(...onePieces.map(({ p }) => p.x + p.w)) + 8))
        : upperPlaced.length > 0
          ? Math.min(82, upperRight + 12)
          : 58;
    push(aisleCenter, bottomCenterY);
    push(aisleCenter - 5, bottomCenterY);
    push(aisleCenter + 5, bottomCenterY);
    push(Math.min(78, Math.max(46, aisleCenter)), Math.min(88, bottomCenterY - 8));
    if (lowerPlaced.length && lowerLeft > upperRight && lowerLeft - upperRight >= 14) {
      push(Math.min(lowerLeft - 2, Math.max(upperRight + 2, aisleCenter)), bottomCenterY);
    }
    push(52, bottomCenterY);
    push(88, bottomCenterY);
    push(12, bottomCenterY);
    push(50, 58);
  } else if (layout.layoutMode === 'accessory' || layout.sizeClass === 'small') {
    if (primaryAnchor) push(primaryAnchor.x + primaryAnchor.w * 0.22, primaryAnchor.y + primaryAnchor.h * 0.82);
    if (onePieces[0]) push(onePieces[0].p.x + onePieces[0].p.w * 0.78, onePieces[0].p.y + onePieces[0].p.h * 0.80);
    if (lowerPlaced[0]) push(Math.min(93, lowerPlaced[0].p.x + lowerPlaced[0].p.w * 0.72), Math.min(88, lowerPlaced[0].p.y + lowerPlaced[0].p.h * 0.80));
    push(12, 80);
    push(86, 76);
    push(8, 64);
    push(90, 62);
    push(48, 88);
  } else {
    if (primaryAnchor) push(primaryAnchor.x + primaryAnchor.w * 0.22, primaryAnchor.y + primaryAnchor.h * 0.82);
    if (onePieces[0]) push(onePieces[0].p.x + onePieces[0].p.w * 0.78, onePieces[0].p.y + onePieces[0].p.h * 0.80);
    const upperRight = upperPlaced.length ? Math.max(...upperPlaced.map(({ p }) => p.x + p.w)) : 0;
    const lowerLeft = lowerPlaced.length ? Math.min(...lowerPlaced.map(({ p }) => p.x)) : 100;
    if (lowerLeft > upperRight + 4) push((upperRight + lowerLeft) / 2, 78);
    push(12, 80);
    push(88, 78);
    push(7, 62);
    push(93, 60);
    push(50, 88);
    push(78, 46);
  }
  return anchors;
}

function placeResolvedBags(
  items: LayoutItem[],
  placements: CollagePlacement[],
  bagPlans: Map<number, ResolvedBagLayout>,
  orderedUpper: number[],
  orderedLower: number[],
): void {
  const upperRankMap = new Map<number, number>();
  orderedUpper.forEach((idx, rank) => upperRankMap.set(idx, rank));
  const lowerRankMap = new Map<number, number>();
  orderedLower.forEach((idx, rank) => lowerRankMap.set(idx, rank));
  const bagIndices = [...bagPlans.keys()];
  const evidenceBags = bagIndices.filter((idx) => bagUsesResolverPolicy(bagPlans.get(idx)!));
  const bagRankMap = new Map<number, number>();
  const priority: Record<BagSizeClass, number> = { large: 0, medium: 1, small: 2 };
  const orderedEvidence = [...evidenceBags].sort((aIdx, bIdx) => {
    const a = bagPlans.get(aIdx)!;
    const b = bagPlans.get(bIdx)!;
    if (priority[a.sizeClass] !== priority[b.sizeClass]) return priority[a.sizeClass] - priority[b.sizeClass];
    const areaDiff = (b.targetWidthPct * b.targetHeightPct) - (a.targetWidthPct * a.targetHeightPct);
    if (Math.abs(areaDiff) > 0.1) return areaDiff;
    const keyCmp = stableItemKey(items[aIdx]!).localeCompare(stableItemKey(items[bIdx]!), 'zh-CN');
    return keyCmp !== 0 ? keyCmp : aIdx - bIdx;
  });
  orderedEvidence.forEach((idx, order) => bagRankMap.set(idx, order));
  bagIndices.forEach((idx, order) => {
    if (!bagRankMap.has(idx)) bagRankMap.set(idx, orderedEvidence.length + order);
  });

  for (const idx of orderedEvidence) {
    const layout = bagPlans.get(idx)!;
    const item = items[idx]!;
    const anchors = bagCandidateAnchors(layout, placements, orderedUpper, orderedLower);
    if (!anchors.length) anchors.push({ xPct: 50, yPct: 75 });
    const preferred = anchors[0]!;
    const rot = layout.sizeClass === 'large' ? 0 : layout.sizeClass === 'small' ? -2.5 : -2;
    const bagRank = 50 + (bagRankMap.get(idx) ?? 0);
    const existing = placements.flatMap((p, i) => (p && i !== idx
      ? [{ p, rank: placementRank(p, upperRankMap, lowerRankMap, bagRankMap) }]
      : []));
    const shrinkSteps = [1, 0.94, 0.88, 0.82, 0.76];
    let best: { placement: CollagePlacement; score: number; hardViolations: number } | null = null;
    let candidateOrder = 0;
    const evaluate = (anchor: BagCandidateAnchor, shrink: number, order: number) => {
      const geo = bagFrameGeometry(layout, item, shrink);
      if (!geo) return null;
      const rect = placeRotatedAtCenter(
        anchor.xPct - geo.offsetXPct,
        anchor.yPct - geo.offsetYPct,
        geo.wPct,
        geo.hPct,
        rot,
      );
      const candidate: CollagePlacement = {
        itemIndex: idx,
        slotIndex: 900 + idx,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        rot,
        z: 1,
        role: 'bag',
        emphasis: 'accent',
      };
      const rectArea = Math.max(0.0001, rect.w * rect.h);
      let score = 0;
      let hardViolations = 0;
      let bagOccluded = 0;
      for (const { p: other, rank: otherRank } of existing) {
        const ov = overlapRect(rect, other);
        if (ov <= 0) continue;
        const otherArea = Math.max(0.0001, other.w * other.h);
        const ovBag = ov / rectArea;
        const ovOther = other.role === 'bag'
          ? ov / Math.min(rectArea, otherArea)
          : ov / otherArea;
        if (GARMENT_ROLES_FOR_OCCLUSION.has(other.role)) {
          if (bagRank > otherRank) {
            const visibility = 1 - ovOther;
            if (visibility < 0.60) {
              hardViolations += 1;
              score += 1200 + (0.60 - visibility) * 2000;
            } else {
              score += ovOther * 8;
            }
          } else {
            bagOccluded = 1 - (1 - bagOccluded) * (1 - Math.min(1, ovBag));
            score += ovBag * 5;
          }
        } else if (other.role === 'bag') {
          score += ovOther * 40;
          if (ovOther > 0.35) hardViolations += 1;
          bagOccluded = 1 - (1 - bagOccluded) * (1 - Math.min(1, ovBag));
        } else {
          score += ovOther * 10;
        }
      }
      const bagVisibility = 1 - bagOccluded;
      if (layout.sizeClass === 'large' && bagVisibility < 0.90) {
        hardViolations += 1;
        score += 900 + (0.90 - bagVisibility) * 1800;
      } else if (bagVisibility < 0.55) {
        score += (0.55 - bagVisibility) * 200;
      }
      const distance = Math.hypot(anchor.xPct - preferred.xPct, anchor.yPct - preferred.yPct);
      score += distance * (layout.layoutMode === 'dedicated' ? 0.25 : 0.35);
      if (shrink < 0.999) score += (1 - shrink) * 30;
      score += Math.max(0, 1 - rect.shrink) * 35;
      score += order * 0.01;
      return { placement: candidate, score, hardViolations };
    };
    for (const shrink of shrinkSteps) {
      let levelBest: { placement: CollagePlacement; score: number; hardViolations: number } | null = null;
      for (const anchor of anchors) {
        const result = evaluate(anchor, shrink, candidateOrder++);
        if (!result) continue;
        if (
          !best
          || result.hardViolations < best.hardViolations
          || (result.hardViolations === best.hardViolations && result.score < best.score)
        ) {
          best = result;
        }
        if (!levelBest || result.hardViolations < levelBest.hardViolations || (result.hardViolations === levelBest.hardViolations && result.score < levelBest.score)) {
          levelBest = result;
        }
      }
      if (levelBest && levelBest.hardViolations === 0 && best && best.hardViolations === 0) break;
    }
    placements[idx] = best!.placement;
  }
}

/** Bare-category (no real size/geometry evidence) bag placement for legacy
 * compositions. Uses the unified resolver's legacy frame dimensions and keeps
 * old simple-layout positions stable while letting accessories avoid them. */
function placeLegacyBags(
  items: LayoutItem[],
  placements: CollagePlacement[],
  bagPlans: Map<number, ResolvedBagLayout>,
  lockedBags: Set<number>,
  upperAnchorIdx: number | undefined,
): void {
  const anchor = upperAnchorIdx !== undefined
    ? placements[upperAnchorIdx]
    : placements.find((p) => p && (p.role === 'one_piece' || p.role === 'bottom'));
  const ordered = [...bagPlans.entries()]
    .filter(([idx, plan]) => !bagUsesResolverPolicy(plan) && !lockedBags.has(idx))
    .sort(([aIdx], [bIdx]) => {
      const keyCmp = stableItemKey(items[aIdx]!).localeCompare(stableItemKey(items[bIdx]!), 'zh-CN');
      return keyCmp !== 0 ? keyCmp : aIdx - bIdx;
    });
  for (const [idx, layout] of ordered) {
    if (!placements[idx]) {
      const rect = bounded(2, 60, layout.legacyFrameWidthPct, layout.legacyFrameHeightPct);
      placements[idx] = {
        itemIndex: idx,
        slotIndex: 800 + idx,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        rot: -3,
        z: 1,
        role: 'bag',
        emphasis: 'accent',
      };
    }
    const p = placements[idx]!;
    const w = layout.legacyFrameWidthPct;
    const h = layout.legacyFrameHeightPct;
    const smallOld = layout.family === 'clutch';
    const largeOld = layout.family === 'backpack' || layout.family === 'outdoor_backpack'
      || layout.family === 'travel_duffel' || layout.family === 'suitcase';
    if (!smallOld && !largeOld && p.w <= 27 && p.y >= 48 && (p.x <= 16 || p.x >= 66)) {
      continue;
    }
    if (!anchor) continue;
    const rect = bounded(anchor.x - 2, anchor.y + anchor.h * 0.66, w, h);
    Object.assign(p, rect, { rot: -3 });
  }
}

function assignDedicatedBigBagBase(
  items: readonly LayoutItem[],
  roles: readonly CollageRole[],
  placements: CollagePlacement[],
  orderedUpper: readonly number[],
  orderedLower: readonly number[],
  onePieces: readonly number[],
  shoes: readonly number[],
  restAcc: readonly number[],
  others: readonly number[],
): void {
  let slotSeq = 0;
  const assign = (
    itemIndex: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rot: number,
    emphasis: CollageEmphasis,
  ) => {
    const rect = bounded(x, y, round2(w), round2(h));
    placements[itemIndex] = {
      itemIndex,
      slotIndex: slotSeq++,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      rot: round2(rot),
      z: 0,
      role: roles[itemIndex]!,
      emphasis,
    };
  };
  const n = orderedUpper.length;
  const upperSpecs: Array<{ x: number; y: number; w: number; h: number; rot: number }> = n <= 1
    ? [{ x: 3, y: 3, w: 39, h: 86, rot: -3 }]
    : n === 2
      ? [
          { x: 2, y: 3, w: 34, h: 86, rot: -3 },
          { x: 17, y: 20, w: 27, h: 64, rot: -1 },
        ]
      : n === 3
        ? [
            { x: 2, y: 3, w: 30, h: 84, rot: -3 },
            { x: 14, y: 14, w: 26, h: 68, rot: -1 },
            { x: 27, y: 26, w: 22, h: 56, rot: 1.5 },
          ]
        : Array.from({ length: n }, (_, i) => {
            const bandRight = 50;
            const w = Math.max(13, 26 - i * 3);
            const maxStart = Math.max(1.8, bandRight - w);
            const x = n > 1 ? 1.8 + (maxStart - 1.8) * (i / (n - 1)) : 1.8;
            const t = i / Math.max(1, n - 1);
            return {
              x,
              y: 3 + t * 32,
              w,
              h: Math.max(43, 82 - t * 38),
              rot: -3 + t * 5,
            };
          });
  orderedUpper.forEach((idx, i) => {
    const spec = upperSpecs[Math.min(i, upperSpecs.length - 1)]!;
    const item = items[idx]!;
    const isLong = !EXPLICIT_SHORT.test(item.name ?? '') && (SHELL_OUTERWEAR.has(item.subcategory ?? '') || EXPLICIT_LONG.test(item.name ?? ''));
    assign(idx, spec.x, spec.y, spec.w, i === 0 && isLong ? Math.max(spec.h, 84) : spec.h, spec.rot, i === 0 ? 'hero' : 'secondary');
  });
  onePieces.forEach((idx, i) => {
    const x = n > 0 ? 35 + i * 4 : 8 + i * 5;
    const w = n > 0 ? 32 : 40;
    assign(idx, x, 4 + i * 3, w, 86, 2, 'hero');
  });
  if (orderedLower.length >= 2) {
    const [outer, inner, ...extra] = orderedLower;
    assign(outer!, 62, 11, 30, 71, 3, 'secondary');
    assign(inner!, 74, 3, 22, 64, -2.5, 'secondary');
    extra.forEach((idx, i) => {
      const w = 16;
      assign(idx, Math.min(98 - w, 80 + i * 3), 6 + i * 3, w, 58 - i * 4, 2, 'secondary');
    });
  } else if (orderedLower.length === 1) {
    assign(orderedLower[0]!, 70, 5, 27, 72, 3.5, 'secondary');
  }
  const stableOrder = (indices: readonly number[]) => [...indices].sort((a, b) => {
    const cmp = stableItemKey(items[a]!).localeCompare(stableItemKey(items[b]!), 'zh-CN');
    return cmp !== 0 ? cmp : a - b;
  });
  stableOrder(shoes).forEach((idx, i) => {
    const item = items[idx]!;
    const longBoot = ['long_boots', 'hiking_boots', 'rain_boots'].includes(item.subcategory ?? '');
    const w = longBoot ? 22 : 25;
    const h = longBoot ? 40 : 23;
    assign(idx, Math.min(97 - w, 72 + i * 5), longBoot ? 55 : 75, w, h, i === 0 ? 1.5 : -1.5, 'accent');
  });
  stableOrder(restAcc).forEach((idx, i) => {
    const slot = EXTRA_ACCENT_SLOTS[i % EXTRA_ACCENT_SLOTS.length]!;
    assign(idx, slot.x, slot.y, slot.w, slot.h, slot.rot, 'accent');
  });
  stableOrder(others).forEach((idx, i) => {
    const slot = OTHER_SAFE_SLOTS[i % OTHER_SAFE_SLOTS.length]!;
    assign(idx, slot.x, slot.y, slot.w, slot.h, slot.rot, 'accent');
  });
}

function applyDoubleLowerGeometry(
  roles: readonly CollageRole[],
  placements: CollagePlacement[],
  orderedLower: readonly number[],
  ctx: { reservedForBigBag: boolean; upperCount: number; hasOnePiece: boolean },
): void {
  if (orderedLower.length < 2) return;
  const [outer, inner, ...extra] = orderedLower;
  const spec = ctx.reservedForBigBag
    ? { outerX: 62, outerW: 30, innerX: 74, innerW: 22 }
    : ctx.upperCount >= 3 || ctx.hasOnePiece
      ? { outerX: 59, outerW: 31, innerX: 72, innerW: 24 }
      : { outerX: 55, outerW: 33, innerX: 69, innerW: 25 };
  const set = (idx: number | undefined, x: number, y: number, w: number, h: number, rot: number, emphasis: CollageEmphasis) => {
    if (idx === undefined) return;
    const rect = bounded(x, y, w, h);
    placements[idx] = {
      itemIndex: idx,
      slotIndex: placements[idx]?.slotIndex ?? 500 + idx,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      rot,
      z: placements[idx]?.z ?? 0,
      role: roles[idx]!,
      emphasis,
    };
  };
  // Anchor centers are biased so silhouette-fitted full-length trousers can
  // stagger vertically (outer lower/front, leggings upper-right) inside the board.
  set(outer, spec.outerX, 19, spec.outerW, 70, 1.5, 'secondary');
  set(inner, spec.innerX, 12, spec.innerW, 66, -2, 'secondary');
  extra.forEach((idx, i) => {
    const w = 16;
    set(idx, Math.min(98 - w, 80 + i * 3), 14 + i * 3, w, 58 - i * 4, 2, 'secondary');
  });
}

function maxFrameWidthForRole(role: CollageRole): number {
  switch (role) {
    case 'outer': return 56;
    case 'top': return 46;
    case 'one_piece': return 50;
    case 'bottom': return 46;
    case 'shoes': return 36;
    default: return 54;
  }
}

function shouldUseGoldenPath(items: readonly LayoutItem[], roles: readonly CollageRole[]): boolean {
  const count = items.length;
  if (count === 0) return false;
  const upperIndices = roles.flatMap((r, i) => (r === 'outer' || r === 'top' ? [i] : []));
  const onePieceCount = roles.filter((r) => r === 'one_piece').length;
  const lowerCount = roles.filter((r) => r === 'bottom').length;
  const mainShoeCount = roles.filter((r, i) => r === 'shoes' && !isSockLike(items[i]!)).length;
  const bagCount = roles.filter((r) => r === 'bag').length;
  const otherAccCount = roles.filter((r, i) =>
    r === 'hat' || r === 'other' || r === 'accessory' || (r === 'shoes' && isSockLike(items[i]!))
  ).length;

  // Standard 4-piece or 5-piece (with bag) editorial baseline
  if (
    upperIndices.length === 2 &&
    onePieceCount === 0 &&
    lowerCount === 1 &&
    mainShoeCount === 1 &&
    bagCount <= 1 &&
    otherAccCount === 0
  ) {
    return true;
  }

  // Simple 1/2/3-piece sets (at most 2 upper garments, no accessory crowd)
  if (count <= 3 && upperIndices.length <= 2) {
    return true;
  }

  // 4-piece all-tops or legacy small sets without 3+ upper crowding or complex dress+outer
  if (upperIndices.length >= 3) {
    return false;
  }
  if (onePieceCount >= 1 && upperIndices.length >= 1 && count >= 5) {
    return false;
  }
  if (otherAccCount >= 3) {
    return false;
  }

  return true;
}

/**
 * Compatibility view for callers that only need placements. The full plan
 * owns omissions and board boundaries, and must be used for rendering.
 */
export function buildCollageLayout(items: readonly LayoutItem[]): CollagePlacement[] {
  return solveCollageScene(items).boards
    .flatMap(board => board.placements)
    .sort((a, b) => a.itemIndex - b.itemIndex);
}

/**
 * 16:10主题纸面上的透明单品叠放布局，坐标均为画布百分比。
 * 槽位决定构图，平铺可见面积独立决定前后：大件打底、小件置前，同时控制遮挡。
 * 路径 A 严格保留已验收的 4/5 件黄金比例并按语义层序排上装；
 * 路径 B 为 3+ 上装、连衣裙+多层与多饰品提供无溢出横向分带布局。
 */
export function buildLegacyCollageLayout(items: LayoutItem[]): CollagePlacement[] {
  const count = items.length;
  if (count === 0) return [];

  const roles = items.map((item) => effectiveRole(item));
  const upperIndices = roles.flatMap((r, i) => (r === 'outer' || r === 'top' ? [i] : []));
  const orderedUpper = sortUpperIndices(items, upperIndices);
  const orderedLower = sortLowerIndices(
    items,
    roles.flatMap((r, i) => (r === 'bottom' ? [i] : [])),
  );
  const onePieces = roles.flatMap((r, i) => (r === 'one_piece' ? [i] : []));
  const shoes = roles.flatMap((r, i) => (r === 'shoes' ? [i] : []));
  const bagIndices = roles.flatMap((r, i) => (r === 'bag' ? [i] : []));
  const restAcc = roles.flatMap((r, i) => (r === 'hat' || r === 'accessory' ? [i] : []));
  const others = roles.flatMap((r, i) => (r === 'other' ? [i] : []));

  const bagPlans = new Map<number, ResolvedBagLayout>();
  for (const idx of bagIndices) bagPlans.set(idx, resolveBagLayout(asBagItem(items[idx]!)));
  const hasDedicatedBigBag = [...bagPlans.values()].some((layout) => bagUsesResolverPolicy(layout) && layout.layoutMode === 'dedicated')
    && (upperIndices.length > 0 || onePieces.length > 0 || orderedLower.length > 0);
  const useDedicatedLayerRules = orderedUpper.length >= 3
    || orderedLower.length >= 2
    || (onePieces.length >= 1 && count >= 3);
  const useGolden = !hasDedicatedBigBag
    && !useDedicatedLayerRules
    && shouldUseGoldenPath(items, roles);

  const placements = new Array<CollagePlacement>(count);
  const lockedBags = new Set<number>();

  if (hasDedicatedBigBag) {
    assignDedicatedBigBagBase(
      items, roles, placements, orderedUpper, orderedLower, onePieces, shoes, restAcc, others,
    );
  } else if (useGolden) {
    assignGoldenTemplate(items, roles, placements);
  } else {
    assignAdaptiveBands(items, roles, placements, lockedBags);
  }
  if (orderedLower.length >= 2) {
    applyDoubleLowerGeometry(roles, placements, orderedLower, {
      reservedForBigBag: hasDedicatedBigBag,
      upperCount: orderedUpper.length,
      hasOnePiece: onePieces.length > 0,
    });
  }

  fitGarmentFrames(items, placements, lockedBags);

  const upperLayerIndex = new Map<number, number>();
  orderedUpper.forEach((idx, rank) => upperLayerIndex.set(idx, rank));
  const upperCount = orderedUpper.length;
  const orderedUpperSet = new Set(orderedUpper);

  // Main garment sizing: legacy geometry when no silhouette is available;
  // real silhouette target fitting when a foreground box exists.
  for (const p of placements) {
    if (!p || !MAIN_GARMENT_ROLES.has(p.role)) continue;
    const item = items[p.itemIndex]!;
    const isOrderedUpper = orderedUpperSet.has(p.itemIndex);
    const layerIdx = isOrderedUpper ? (upperLayerIndex.get(p.itemIndex) ?? 0) : 0;
    const target = resolveVisibleTarget(item, p.role, layerIdx, isOrderedUpper ? upperCount : 1);
    if (usableForegroundBox(item.foregroundBox) && target) {
      applySilhouetteFit(p, item, target, {
        maxFrameWidthPct: maxFrameWidthForRole(p.role),
        scaleMultiplier: measurementFrameScale(item),
      });
    } else if (count > 1) {
      applyMeasurementScale(p, item);
    }
  }

  // Evidence-backed bags are placed after garments/accessories by the
  // unified candidate engine; remove their placeholder base slot first.
  for (const idx of bagIndices) {
    const plan = bagPlans.get(idx);
    if (plan && bagUsesResolverPolicy(plan)) placements[idx] = undefined as unknown as CollagePlacement;
  }

  const upperAnchorIdx = orderedUpper[0];
  placeLegacyBags(items, placements, bagPlans, lockedBags, upperAnchorIdx);

  placeSemanticAccessories(items, placements, lockedBags, upperAnchorIdx, !useGolden);

  // Shoes: silhouette target width (19–29%) when real silhouette exists;
  // otherwise keep the approved linear 12% shrink around the same center.
  for (const shoe of placements) {
    if (!shoe || shoe.role !== 'shoes') continue;
    const item = items[shoe.itemIndex]!;
    if (usableForegroundBox(item.foregroundBox)) {
      const target = resolveVisibleTarget(item, 'shoes', 0, 0);
      if (target) {
        applySilhouetteFit(shoe, item, target, {
          maxFrameWidthPct: maxFrameWidthForRole('shoes'),
          scaleMultiplier: measurementFrameScale(item),
        });
      }
    } else if (count > 1) {
      const w = round2(shoe.w * 0.88);
      const h = round2(shoe.h * 0.88);
      Object.assign(shoe, bounded(shoe.x + (shoe.w - w) / 2, shoe.y + (shoe.h - h) / 2, w, h));
      applyMeasurementScale(shoe, item);
    }
  }

  // Evidence-backed bags use the unified resolver and candidate selection;
  // bare legacy-category bags keep their old simple-composition base slot.
  placeResolvedBags(items, placements, bagPlans, orderedUpper, orderedLower);

  for (const p of placements) {
    if (p) fitRotatedFrame(p);
  }

  // Semantic z-order: explicit layer order drives tops vs outerwear and
  // skirt/outer-trousers over leggings, rather than area alone.
  const upperRankMap = new Map<number, number>();
  orderedUpper.forEach((idx, rank) => upperRankMap.set(idx, rank));
  const lowerRankMap = new Map<number, number>();
  orderedLower.forEach((idx, rank) => lowerRankMap.set(idx, rank));
  const bagPriority: Record<BagSizeClass, number> = { large: 0, medium: 1, small: 2 };
  const orderedBagZ = [...bagIndices].sort((aIdx, bIdx) => {
    const a = bagPlans.get(aIdx);
    const b = bagPlans.get(bIdx);
    const ap = a ? bagPriority[a.sizeClass] : 1;
    const bp = b ? bagPriority[b.sizeClass] : 1;
    if (ap !== bp) return ap - bp;
    const keyCmp = stableItemKey(items[aIdx]!).localeCompare(stableItemKey(items[bIdx]!), 'zh-CN');
    return keyCmp !== 0 ? keyCmp : aIdx - bIdx;
  });
  const bagRankMap = new Map<number, number>();
  orderedBagZ.forEach((idx, rank) => bagRankMap.set(idx, rank));

  [...placements.filter((p): p is CollagePlacement => Boolean(p))]
    .sort((a, b) => {
      const aRank = placementRank(a, upperRankMap, lowerRankMap, bagRankMap);
      const bRank = placementRank(b, upperRankMap, lowerRankMap, bagRankMap);
      if (aRank !== bRank) return aRank - bRank;
      if (a.slotIndex !== b.slotIndex) return a.slotIndex - b.slotIndex;
      return a.itemIndex - b.itemIndex;
    })
    .forEach((placement, index) => {
      placement.z = index + 1;
    });

  const optimized = optimizeCollageLayout(items, placements, {
    roles,
    orderValues: placements.map((p) => p.z ?? 0),
    orderedUpper,
    orderedLower,
    onePieces,
    bagIndices,
    bagPlans,
  });
  return optimized.placements;
}

function effectiveRole(item: LayoutItem): CollageRole {
  if (item.bodyZone) {
    switch (item.bodyZone) {
      case 'upper': return roleForCategory(item.category ?? 'tops', item.subcategory);
      case 'one_piece': return 'one_piece';
      case 'lower': return 'bottom';
      case 'feet': return isSockLike(item) ? 'accessory' : 'shoes';
      case 'bag': return 'bag';
      case 'head': return 'hat';
      case 'ear':
      case 'neck':
      case 'wrist':
      case 'waist':
      case 'chest': return 'accessory';
      case 'other': return 'other';
    }
  }
  return roleForCategory(item.category, item.subcategory);
}

function assignGoldenTemplate(
  items: readonly LayoutItem[],
  roles: readonly CollageRole[],
  placements: CollagePlacement[],
): void {
  const count = items.length;
  const templates = templatesForCount(count, [...roles]);
  const used = new Array<boolean>(count).fill(false);
  const stableOrder = Array.from({ length: count }, (_, i) => i).sort((a, b) => {
    const cmp = stableItemKey(items[a]!).localeCompare(stableItemKey(items[b]!), 'zh-CN');
    return cmp !== 0 ? cmp : a - b;
  });

  const upperSorted = sortUpperIndices(
    items,
    roles.flatMap((r, i) => (r === 'outer' || r === 'top' ? [i] : [])),
  );
  let upperCursor = 0;

  // For standard 4/5-piece sets (2 uppers + 1 lower + 1 shoe), deterministically
  // bind outer -> SLOT_COAT (slot 0) and inner -> SLOT_INNER_TOP (slot 2)
  // even when both items share the same subcategory or role.
  const isTwoUpperPair =
    upperSorted.length === 2 &&
    count >= 4 &&
    roles.filter((r) => r === 'one_piece').length === 0 &&
    roles.filter((r) => r === 'bottom').length === 1 &&
    roles.filter((r) => r === 'shoes').length === 1;

  templates.forEach((slot, slotIndex) => {
    let picked = -1;
    if (isTwoUpperPair && slotIndex === 0) {
      picked = upperSorted[0]!;
      upperCursor = 1;
    } else if (isTwoUpperPair && slotIndex === 2) {
      picked = upperSorted[1]!;
      upperCursor = 2;
    } else {
      for (const role of slot.prefer) {
        if (role === 'outer' || role === 'top') {
          const nextSorted = upperSorted.find((idx) => !used[idx] && roles[idx] === role);
          if (nextSorted !== undefined) {
            picked = nextSorted;
            break;
          }
          continue;
        }
        const found = stableOrder.find((idx) => !used[idx] && roles[idx] === role);
        if (found !== undefined) {
          picked = found;
          break;
        }
      }
      if (picked === -1) {
        // Prefer remaining sorted upper garments over arbitrary index
        while (upperCursor < upperSorted.length && used[upperSorted[upperCursor]!]) {
          upperCursor += 1;
        }
        if (upperCursor < upperSorted.length) {
          picked = upperSorted[upperCursor]!;
          upperCursor += 1;
        } else {
          picked = stableOrder.find((idx) => !used[idx]) ?? -1;
        }
      }
    }
    if (picked === -1) return;
    used[picked] = true;
    placements[picked] = {
      itemIndex: picked,
      slotIndex,
      x: round2(slot.x),
      y: round2(slot.y),
      w: round2(slot.w),
      h: round2(slot.h),
      rot: round2(slot.rot),
      z: slot.z,
      role: roles[picked]!,
      emphasis: slot.emphasis,
    };
  });
}

function assignAdaptiveBands(
  items: readonly LayoutItem[],
  roles: readonly CollageRole[],
  placements: CollagePlacement[],
  lockedBags: Set<number>,
): void {
  const upperSorted = sortUpperIndices(
    items,
    roles.flatMap((r, i) => (r === 'outer' || r === 'top' ? [i] : [])),
  );
  const onePieces = roles.flatMap((r, i) => (r === 'one_piece' ? [i] : []));
  const lowers = roles.flatMap((r, i) => (r === 'bottom' ? [i] : []));
  const shoes = roles.flatMap((r, i) => (r === 'shoes' ? [i] : []));
  const bags = roles.flatMap((r, i) => (r === 'bag' ? [i] : []));
  const others = roles.flatMap((r, i) => (r === 'other' ? [i] : []));
  const restAcc = roles.flatMap((r, i) => (r === 'hat' || r === 'accessory' ? [i] : []));
  const stable = (indices: number[]) => [...indices].sort((a, b) => {
    const cmp = stableItemKey(items[a]!).localeCompare(stableItemKey(items[b]!), 'zh-CN');
    return cmp !== 0 ? cmp : a - b;
  });
  const orderedLowersInput = stable(lowers);
  const orderedShoesInput = stable(shoes);
  const orderedBagsInput = stable(bags);
  const orderedRestAccInput = stable(restAcc);
  const orderedOthersInput = stable(others);

  let slotSeq = 0;
  const assign = (
    itemIndex: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rot: number,
    emphasis: CollageEmphasis,
  ) => {
    const rect = bounded(x, y, round2(w), round2(h));
    placements[itemIndex] = {
      itemIndex,
      slotIndex: slotSeq++,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      rot: round2(rot),
      z: slotSeq,
      role: roles[itemIndex]!,
      emphasis,
    };
  };

  const hasLower = lowers.length > 0;
  const hasOnePiece = onePieces.length > 0;
  const upperCount = upperSorted.length;

  // 1. Upper-body band (left -> right staggered by layer order)
  if (hasOnePiece && upperCount >= 1) {
    // Dress + outer/mid layers: layers staggered on left, dress occupies tall center-right hero zone
    if (upperCount === 1) {
      assign(upperSorted[0]!, 3, 5, 38, 82, -3, 'hero');
    } else if (upperCount === 2) {
      assign(upperSorted[0]!, 3, 5, 32, 79, -3, 'hero');
      assign(upperSorted[1]!, 21, 16, 28, 66, -1, 'secondary');
    } else {
      const bandRight = 46;
      const w = Math.max(20, Math.min(28, 36 - (upperCount - 2) * 3));
      const span = Math.max(0, bandRight - 3 - w);
      const step = upperCount > 1 ? span / (upperCount - 1) : 0;
      upperSorted.forEach((idx, i) => {
        const y = Math.min(28, 5 + i * 8);
        const h = Math.max(52, 78 - i * 8);
        const rot = -3 + (i / Math.max(1, upperCount - 1)) * 3.5;
        assign(idx, 3 + i * step, y, w, h, rot, i === 0 ? 'hero' : 'secondary');
      });
    }

    // Main one-piece dress occupies right-center vertical depth
    onePieces.forEach((idx, i) => {
      const x = hasLower ? 41 + i * 4 : Math.min(58, (upperCount === 1 ? 43 : 49) + i * 5);
      const w = hasLower ? 30 : 38;
      assign(idx, x, 5 + i * 3, w, 86, 2 + i, 'hero');
    });
  } else if (upperCount === 3 && (hasLower || bags.length > 0 || shoes.length > 0)) {
    // Explicit 3-layer upper-body golden geometry (fixes Fig A & Fig C main push)
    const layerSpecs = lowers.length >= 2
      ? [
          { x: 3, y: 4, w: 29, h: 80, rot: -3, emphasis: 'hero' as const },
          { x: 16, y: 15, w: 26, h: 68, rot: -1, emphasis: 'secondary' as const },
          { x: 30, y: 26, w: 23, h: 56, rot: 1.5, emphasis: 'secondary' as const },
        ]
      : [
          { x: 3, y: 4, w: 33, h: 80, rot: -3, emphasis: 'hero' as const },
          { x: 21, y: 15, w: 30, h: 68, rot: -1, emphasis: 'secondary' as const },
          { x: 38, y: 26, w: 26, h: 56, rot: 1.5, emphasis: 'secondary' as const },
        ];
    upperSorted.forEach((idx, i) => {
      const spec = layerSpecs[i]!;
      const item = items[idx]!;
      const isLong = !EXPLICIT_SHORT.test(item.name ?? '') && (SHELL_OUTERWEAR.has(item.subcategory ?? '') || EXPLICIT_LONG.test(item.name ?? ''));
      const h = i === 0 ? (isLong ? 84 : 76) : spec.h;
      assign(idx, spec.x, spec.y, spec.w, h, spec.rot, spec.emphasis);
    });
  } else if (upperCount >= 3) {
    // Dedicated 4-layer staircase: outermost top-left, each inner layer
    // shifted down/right and smaller so shoulder lines/collars stay visible.
    if (upperCount === 4) {
      const specs = hasLower
        ? [
            { x: 2, y: 4, w: 26, h: 78, rot: -3 },
            { x: 13, y: 13, w: 24, h: 68, rot: -1.3 },
            { x: 24, y: 22, w: 22, h: 58, rot: 0.4 },
            { x: 35, y: 31, w: 20, h: 48, rot: 2.1 },
          ]
        : [
            { x: 2, y: 4, w: 30, h: 78, rot: -3 },
            { x: 15, y: 13, w: 27, h: 68, rot: -1.3 },
            { x: 29, y: 22, w: 24, h: 58, rot: 0.4 },
            { x: 43, y: 31, w: 21, h: 48, rot: 2.1 },
          ];
      upperSorted.forEach((idx, i) => {
        const spec = specs[i]!;
        assign(idx, spec.x, spec.y, spec.w, spec.h, spec.rot, i === 0 ? 'hero' : 'secondary');
      });
    } else {
      // 5+ upper garments: compressed staircase within the left band.
      const bandRight = hasLower ? 56 : 96;
      const minW = 13;
      const specs = upperSorted.map((_, i) => {
        const t = i / Math.max(1, upperCount - 1);
        const w = Math.max(minW, (bandRight - 2) * 0.42 - t * 8);
        const maxStart = Math.max(1, bandRight - w);
        return {
          x: 2 + (maxStart - 2) * t,
          y: 4 + t * 30,
          w,
          h: Math.max(42, 78 - t * 36),
          rot: -3 + t * 5,
        };
      });
      upperSorted.forEach((idx, i) => {
        const spec = specs[i]!;
        assign(idx, spec.x, spec.y, spec.w, spec.h, spec.rot, i === 0 ? 'hero' : 'secondary');
      });
    }
  } else {
    // 0–2 upper garments (complex accessory / dress combos)
    upperSorted.forEach((idx, i) => {
      if (i === 0) assign(idx, 4, 3, 46, 86, -4, 'hero');
      else assign(idx, 32, 24, 36, 60, -1.5, 'secondary');
    });
    onePieces.forEach((idx, i) => {
      assign(idx, 20 + i * 10, 4, 44, 86, -2 + i * 3, 'hero');
    });
  }

  // 2. Lower-body band (right side, clear of upper garments)
  orderedLowersInput.forEach((idx, i) => {
    const x = upperCount >= 3 ? 65 + i * 3 : hasOnePiece ? 67 + i * 3 : 58 + i * 3;
    const w = upperCount >= 3 ? 31 : hasOnePiece ? 29 : 36;
    const h = 70;
    assign(idx, x, 6 + i * 3, w, h, 3.5 - i, 'secondary');
  });

  // 3. Shoes (anchored below lower hem / dress hem; fine-tuned in placeSemanticAccessories)
  orderedShoesInput.forEach((idx, i) => {
    const item = items[idx]!;
    const isLongBoot = ['long_boots', 'hiking_boots', 'rain_boots'].includes(item.subcategory ?? '');
    const w = isLongBoot ? 23 : 32;
    const h = isLongBoot ? 41 : 25;
    const x = Math.min(96 - w, (hasOnePiece ? 72 : 65) + i * 6);
    const y = isLongBoot ? 55 : 71;
    assign(idx, x, y, w, h, i === 0 ? 2 : -2, 'accent');
  });

  // 4. Bags: bare-category legacy fallback keeps old simple-composition slot
  // using resolver legacy frame dimensions; evidence bags are placed by the
  // unified resolver candidate engine after garments.
  orderedBagsInput.forEach((idx, i) => {
    const item = items[idx]!;
    const layout = resolveBagLayout(asBagItem(item));
    const w = layout.legacyFrameWidthPct;
    const h = layout.legacyFrameHeightPct;
    if (upperCount >= 3) {
      if (i === 0) {
        assign(idx, 2, 56, w, h, -2, 'accent');
        lockedBags.add(idx);
      } else {
        assign(idx, Math.max(1, 98 - w), 40 + (i - 1) * 14, w, h, 2, 'accent');
        lockedBags.add(idx);
      }
    } else if (hasOnePiece) {
      assign(idx, i === 0 ? 2 : 76, i === 0 ? 58 : 44, w, h, i === 0 ? -2.5 : 2.5, 'accent');
      if (i === 0) lockedBags.add(idx);
    } else {
      assign(idx, i === 0 ? 2 : 75, i === 0 ? 60 : 42, w, h, -3, 'accent');
    }
  });

  // 5. Remaining accessories & hats (semantic anchors will refine positions)
  orderedRestAccInput.forEach((idx, i) => {
    const slot = EXTRA_ACCENT_SLOTS[i % EXTRA_ACCENT_SLOTS.length]!;
    assign(idx, slot.x, slot.y, slot.w, slot.h, slot.rot, 'accent');
  });

  // 6. Unknown / uncategorized items go to conservative bottom/side safe area (never hat slot!)
  orderedOthersInput.forEach((idx, i) => {
    const slot = OTHER_SAFE_SLOTS[i % OTHER_SAFE_SLOTS.length]!;
    const cycle = Math.floor(i / OTHER_SAFE_SLOTS.length);
    const dx = cycle === 0 ? 0 : (cycle % 2 === 1 ? 4 : -4) * Math.ceil(cycle / 2);
    const dy = cycle === 0 ? 0 : -3 * cycle;
    assign(idx, slot.x + dx, slot.y + dy, slot.w, slot.h, slot.rot, 'accent');
  });
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const bounded = (x: number, y: number, w: number, h: number): Rect => ({
  x: round2(Math.min(99 - w, Math.max(1, x))),
  y: round2(Math.min(99 - h, Math.max(1, y))),
  w,
  h,
});

function innerCoreRect(r: Rect): Rect {
  return {
    x: r.x + r.w * 0.25,
    y: r.y + r.h * 0.25,
    w: r.w * 0.5,
    h: r.h * 0.5,
  };
}

function applyMeasurementScale(p: CollagePlacement, item: LayoutItem) {
  const scale = measurementFrameScale(item);
  if (scale === 1) return;
  const w = round2(p.w * scale);
  const h = round2(p.h * scale);
  Object.assign(p, bounded(p.x + (p.w - w) / 2, p.y + (p.h - h) / 2, w, h));
}

const SHORT_TOPS = new Set(['t_shirt', 'polo', 'camisole', 'tank_top', 'tube_top']);
const EXPLICIT_LONG = /长款|长裙|及踝|拖地|长风衣|\bmaxi\b|\blong(?:[- ](?:line|coat|dress|skirt))?\b/i;
const EXPLICIT_SHORT = /短款|短裙|迷你裙|露脐|\bmini\b|\bcrop(?:ped)?\b/i;

function fitGarmentFrames(items: LayoutItem[], placements: CollagePlacement[], lockedBags: Set<number>): void {
  if (placements.length <= 1) return;
  const mainCount = placements.filter((p) => p && ['outer', 'top', 'one_piece', 'bottom'].includes(p.role)).length;
  for (const p of placements) {
    if (!p) continue;
    if (lockedBags.has(p.itemIndex)) continue;
    const item = items[p.itemIndex]!;
    const sub = item.subcategory ?? '';
    const name = item.name ?? '';
    const isShort = EXPLICIT_SHORT.test(name);
    const isLong = EXPLICIT_LONG.test(name);
    let w = p.w;
    let h = p.h;
    if (p.role === 'outer') {
      const long = !isShort && (SHELL_OUTERWEAR.has(sub) || isLong);
      if (long && mainCount <= 3 && p.emphasis !== 'accent') h = Math.max(h, 85);
      if (!long) h = Math.min(h, 79);
    } else if (p.role === 'one_piece') {
      if (isShort) h = Math.min(h, 75);
      else if (mainCount <= 3) h = Math.max(h, 85);
    } else if (p.role === 'top') {
      h = Math.min(h, SHORT_TOPS.has(sub) || isShort ? 69 : 78);
    } else if (p.role === 'bottom') {
      if (item.category === 'pants' && (sub.includes('shorts') || /短裤|热裤/.test(name))) {
        h = Math.min(h, 52);
      } else if (item.category === 'skirts') {
        if (isShort) h = Math.min(h, 53);
        else if (isLong && mainCount <= 3) h = Math.max(h, 80);
        else h = Math.min(h, 76);
      } else if (mainCount <= 3 && p.emphasis !== 'accent') {
        h = Math.max(h, 68);
      }
    } else if (p.role === 'other') {
      w = Math.min(w, 34);
      h = Math.min(h, 48);
    } else if (mainCount === 0 || (p.role === 'accessory' && !accessoryAnchor(item, p.role))) {
      const caps = p.role === 'bag' ? [34, 54] : p.role === 'hat' ? [31, 32] : p.role === 'shoes' ? [40, 32] : [22, 31];
      w = Math.min(w, caps[0]!);
      h = Math.min(h, caps[1]!);
    }
    if (w !== p.w || h !== p.h) Object.assign(p, bounded(p.x + (p.w - w) / 2, p.y + (p.h - h) / 2, w, h));
  }
}

function fitRotatedFrame(p: CollagePlacement): void {
  const rad = Math.abs(p.rot) * Math.PI / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const box = (w: number, h: number) => ({
    w: c * w + s * h / COLLAGE_ASPECT_RATIO,
    h: c * h + s * w * COLLAGE_ASPECT_RATIO,
  });
  let w = p.w;
  let h = p.h;
  const original = box(w, h);
  const limit = 97.98;
  const k = Math.min(1, limit / original.w, limit / original.h);
  if (k < 1) {
    w = round2(w * k);
    h = round2(h * k);
  }
  const aabb = box(w, h);
  const inset = 1.01;
  const cx = Math.max(inset + aabb.w / 2, Math.min(100 - inset - aabb.w / 2, p.x + p.w / 2));
  const cy = Math.max(inset + aabb.h / 2, Math.min(100 - inset - aabb.h / 2, p.y + p.h / 2));
  p.x = round2(cx - w / 2);
  p.y = round2(cy - h / 2);
  p.w = w;
  p.h = h;
}

function placeSemanticAccessories(
  items: LayoutItem[],
  placements: CollagePlacement[],
  lockedBags: Set<number>,
  upperAnchorIdx: number | undefined,
  penalizeCoreOverlap: boolean,
): void {
  const primaryUpper = upperAnchorIdx !== undefined ? placements[upperAnchorIdx] : undefined;
  const onePiece = placements.find((p) => p?.role === 'one_piece');
  const bottom = placements.find((p) => p?.role === 'bottom');
  const anchor = primaryUpper ?? onePiece ?? bottom;
  if (!anchor) return;

  const coreGarments = placements
    .filter((p): p is CollagePlacement => Boolean(p) && ['outer', 'top', 'one_piece', 'bottom'].includes(p!.role))
    .map(innerCoreRect);

  const taken: Rect[] = [];
  for (const bp of placements) {
    if (bp && (bp.role === 'bag' || lockedBags.has(bp.itemIndex))) {
      taken.push({ x: bp.x, y: bp.y, w: bp.w, h: bp.h });
    }
  }

  const ax = anchor.x;
  const ay = anchor.y;
  const aw = anchor.w;
  const ah = anchor.h;
  const anchorCenter = ax + aw / 2;

  const order: AccessoryAnchor[] = ['shoes', 'head', 'ear', 'neck', 'wrist', 'chest', 'waist'];
  const entries = placements
    .flatMap((p) => {
      if (!p || lockedBags.has(p.itemIndex) || p.role === 'bag') return [];
      const kind = accessoryAnchor(items[p.itemIndex]!, p.role);
      if (!kind || kind === 'bag') return [];
      return kind ? [{ p, kind, item: items[p.itemIndex]! }] : [];
    })
    .sort((a, b) => {
      const kindDiff = order.indexOf(a.kind) - order.indexOf(b.kind);
      if (kindDiff !== 0) return kindDiff;
      const keyCmp = stableItemKey(a.item).localeCompare(stableItemKey(b.item), 'zh-CN');
      if (keyCmp !== 0) return keyCmp;
      return a.p.slotIndex - b.p.slotIndex;
    });

  for (const { p, kind, item } of entries) {
    const candidates: Rect[] = [];
    const rect = (x: number, y: number, w: number, h: number) => bounded(x, y, w, h);
    switch (kind) {
      case 'shoes': {
        const socks = isSockLike(item);
        const longBoot = ['long_boots', 'hiking_boots', 'rain_boots'].includes(item.subcategory ?? '');
        if (!socks && !longBoot && p.y >= 60 && p.w <= 43) candidates.push({ x: p.x, y: p.y, w: p.w, h: p.h });
        const w = socks ? 13 : longBoot ? 23 : 36;
        const h = socks ? 17 : longBoot ? 41 : 26;
        const y = longBoot ? 56 : 70;
        const refFoot = bottom ?? onePiece;
        const bx = refFoot ? refFoot.x + refFoot.w * 0.55 - w / 2 : ax + aw * 0.8;
        candidates.push(rect(bx, y, w, h), rect(68, y + 1, w, h), rect(58, y + 2, w, h), rect(23, y + 6, w, h));
        break;
      }
      case 'ear':
        candidates.push(
          rect(ax + aw * 0.12, ay + ah * 0.17, 11, 16),
          rect(ax + aw * 0.22, ay + ah * 0.22, 11, 16),
          rect(ax + aw * 0.04, ay + ah * 0.28, 11, 16),
        );
        break;
      case 'head':
        candidates.push(
          rect(1, 1, 18, 15),
          rect(1, 17, 18, 15),
          rect(Math.max(1, anchorCenter - 25), ay, 18, 15),
        );
        break;
      case 'neck': {
        const scarf = /scarf|shawl|tie|gaiter/i.test(item.subcategory ?? '') || /围巾|丝巾|领带|领结|披肩|脖套/.test(item.name ?? '');
        const w = scarf ? 23 : 15;
        const h = scarf ? 24 : 20;
        candidates.push(
          rect(anchorCenter + 3 - w / 2, ay + ah * 0.06, w, h),
          rect(anchorCenter + 12 - w / 2, ay + ah * 0.04, w, h),
          rect(anchorCenter - 13 - w / 2, ay + ah * 0.12, w, h),
        );
        break;
      }
      case 'wrist': {
        const sub = items[anchor.itemIndex]?.subcategory ?? '';
        const longSleeve = anchor.role === 'outer' || ['sweater_knit', 'hoodie_sweatshirt', 'shirt', 'blouse', 'cardigan', 'fleece_jacket'].includes(sub);
        const cuffY = ay + ah * (longSleeve ? 0.71 : 0.52);
        const isGlove = item.subcategory === 'gloves' || item.subcategory === 'thermal_gloves';
        const w = isGlove ? 19 : 12;
        const h = isGlove ? 23 : 17;
        candidates.push(
          rect(ax + aw * 0.86 - w / 2, cuffY, w, h),
          rect(ax + aw * 0.13 - w / 2, cuffY, w, h),
          rect(ax + aw * 0.91 - w / 2, cuffY + 11, w, h),
        );
        break;
      }
      case 'chest':
        candidates.push(
          rect(anchorCenter - 14, ay + ah * 0.25, 11, 15),
          rect(anchorCenter + 5, ay + ah * 0.22, 11, 15),
        );
        break;
      case 'waist':
        candidates.push(
          rect(anchorCenter - 11, ay + ah * 0.48, 22, 12),
          rect(anchorCenter + 4, ay + ah * 0.50, 22, 12),
        );
        break;
    }
    if (!candidates.length) continue;

    const penalty = (cand: Rect) => {
      const area = cand.w * cand.h;
      const accOverlap = taken.reduce((sum, prior) => sum + overlap(cand, prior), 0) / area;
      if (!penalizeCoreOverlap || kind === 'shoes') return accOverlap;
      const coreOverlap = coreGarments.reduce((sum, core) => sum + overlap(cand, core), 0) / area;
      return accOverlap + coreOverlap * 0.35;
    };

    let best = candidates.reduce((bestCand, candidate) =>
      penalty(candidate) < penalty(bestCand) - 0.02 ? candidate : bestCand,
    );
    const sameRect = (a: Rect, b: Rect) =>
      Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 &&
      Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
    if (taken.some((t) => sameRect(t, best))) {
      const dirs: Array<[number, number]> = [[5, 4], [-5, 4], [5, -4], [-5, -4]];
      for (let step = 1; step <= 8; step += 1) {
        const ring = Math.ceil(step / dirs.length);
        const [ox, oy] = dirs[(step - 1) % dirs.length]!;
        const shifted = bounded(best.x + ox * ring, best.y + oy * ring, best.w, best.h);
        if (!taken.some((t) => sameRect(t, shifted))) {
          best = shifted;
          break;
        }
      }
    }
    Object.assign(p, best, { emphasis: 'accent' as const });
    if (!['shoes', 'head'].includes(kind)) p.rot = 0;
    taken.push(best);
  }
}

export function pickPrimaryImage(images?: ImageRef[] | null): ImageRef | null {
  if (!images || images.length === 0) return null;
  // Preserve server order when no primary exists. Malformed duplicate
  // primaries must not flip the rendered variant on an unrelated reorder.
  let chosen: ImageRef | undefined;
  for (const image of images) {
    if (image.isPrimary && (!chosen || image.assetId < chosen.assetId)) chosen = image;
  }
  return chosen ?? images[0] ?? null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function makeSlot(
  x: number,
  y: number,
  w: number,
  h: number,
  rot: number,
  z: number,
  prefer: CollageRole[],
  emphasis: CollageEmphasis,
): CollageSlotTemplate {
  return { x, y, w, h, rot, z, prefer, emphasis };
}

const OUTER_FIRST: CollageRole[] = ['outer', 'one_piece', 'top', 'bottom', 'other'];
const TOP_FIRST: CollageRole[] = ['top', 'outer', 'one_piece', 'other'];
const BOTTOM_FIRST: CollageRole[] = ['bottom', 'one_piece', 'outer', 'top', 'other'];
const SHOE_FIRST: CollageRole[] = ['shoes', 'bag', 'hat', 'accessory', 'other'];
const BAG_FIRST: CollageRole[] = ['bag', 'hat', 'accessory', 'shoes', 'other'];
const HAT_FIRST: CollageRole[] = ['hat', 'bag', 'accessory', 'shoes', 'other'];
const ACCESSORY_FIRST: CollageRole[] = ['accessory', 'bag', 'hat', 'shoes', 'other'];
const ANY: CollageRole[] = [
  'outer',
  'one_piece',
  'top',
  'bottom',
  'shoes',
  'bag',
  'hat',
  'accessory',
  'other',
];

function templatesForCount(count: number, roles: CollageRole[]): CollageSlotTemplate[] {
  if (count <= 7) {
    if (count === 3) {
      return roles.includes('shoes') ? TEMPLATE_3_ACCENT : TEMPLATE_3_INNER;
    }
    return TEMPLATES[count]!;
  }
  return TEMPLATE_8_BASE.concat(buildExtraSlots(count - 8));
}

const SLOT_COAT = makeSlot(4, 3, 46, 91, -4, 1, OUTER_FIRST, 'hero');
const SLOT_PANTS = makeSlot(57, 6, 37, 70, 4, 2, BOTTOM_FIRST, 'secondary');
const SLOT_INNER_TOP = makeSlot(34, 26, 38, 60, -1.5, 3, TOP_FIRST, 'secondary');
const SLOT_SHOES = makeSlot(59, 70, 37, 26, 2, 4, SHOE_FIRST, 'accent');
const SLOT_ACCENT_LEFT = makeSlot(2, 63, 24, 30, -3, 5, ACCESSORY_FIRST, 'accent');

const TEMPLATE_3_ACCENT: CollageSlotTemplate[] = [
  makeSlot(7, 3, 47, 91, -4, 1, OUTER_FIRST, 'hero'),
  makeSlot(49, 9, 42, 75, 4, 2, BOTTOM_FIRST, 'secondary'),
  makeSlot(51, 70, 41, 26, -2, 3, SHOE_FIRST, 'accent'),
];

const TEMPLATE_3_INNER: CollageSlotTemplate[] = [
  makeSlot(4, 3, 46, 90, -4, 1, OUTER_FIRST, 'hero'),
  makeSlot(57, 6, 37, 74, 4, 2, BOTTOM_FIRST, 'secondary'),
  makeSlot(36, 33, 38, 56, -2, 3, TOP_FIRST, 'accent'),
];

const TEMPLATES: Record<number, CollageSlotTemplate[]> = {
  1: [makeSlot(16, 3, 68, 94, -1.5, 1, ANY, 'hero')],
  2: [
    makeSlot(6, 4, 49, 90, -4, 1, OUTER_FIRST, 'hero'),
    makeSlot(41, 30, 48, 60, 3, 2, BOTTOM_FIRST, 'secondary'),
  ],
  3: TEMPLATE_3_ACCENT,
  4: [SLOT_COAT, SLOT_PANTS, SLOT_INNER_TOP, SLOT_SHOES],
  5: [SLOT_COAT, SLOT_PANTS, SLOT_INNER_TOP, SLOT_SHOES, SLOT_ACCENT_LEFT],
  6: [
    SLOT_COAT,
    SLOT_PANTS,
    SLOT_INNER_TOP,
    SLOT_SHOES,
    SLOT_ACCENT_LEFT,
    makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
  ],
  7: [
    SLOT_COAT,
    SLOT_PANTS,
    SLOT_INNER_TOP,
    SLOT_SHOES,
    SLOT_ACCENT_LEFT,
    makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
    makeSlot(23, 72, 24, 26, 3, 7, ACCESSORY_FIRST, 'accent'),
  ],
};

const TEMPLATE_8_BASE: CollageSlotTemplate[] = [
  SLOT_COAT,
  SLOT_PANTS,
  SLOT_INNER_TOP,
  SLOT_SHOES,
  SLOT_ACCENT_LEFT,
  makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
  makeSlot(23, 72, 24, 26, 3, 7, ACCESSORY_FIRST, 'accent'),
  makeSlot(75, 34, 23, 28, -3, 8, BAG_FIRST, 'accent'),
];

const EXTRA_ACCENT_SLOTS: Array<{ x: number; y: number; w: number; h: number; rot: number }> = [
  { x: 44, y: 0, w: 22, h: 24, rot: -3 },
  { x: 0, y: 34, w: 23, h: 24, rot: 3 },
  { x: 74, y: 58, w: 23, h: 22, rot: -2 },
  { x: 44, y: 72, w: 23, h: 22, rot: 3 },
  { x: 34, y: 4, w: 21, h: 22, rot: 2 },
  { x: 12, y: 42, w: 21, h: 22, rot: -3 },
  { x: 60, y: 42, w: 21, h: 22, rot: 2 },
  { x: 80, y: 20, w: 19, h: 20, rot: -4 },
];

const OTHER_SAFE_SLOTS: Array<{ x: number; y: number; w: number; h: number; rot: number }> = [
  { x: 40, y: 66, w: 22, h: 28, rot: 2 },
  { x: 72, y: 36, w: 22, h: 28, rot: -2 },
  { x: 20, y: 68, w: 22, h: 26, rot: 1.5 },
  { x: 42, y: 36, w: 22, h: 26, rot: -1.5 },
];

function buildExtraSlots(extraCount: number): CollageSlotTemplate[] {
  const extras: CollageSlotTemplate[] = [];
  const perSlot = [HAT_FIRST, SHOE_FIRST, BAG_FIRST, ACCESSORY_FIRST, ANY];
  for (let index = 0; index < extraCount; index += 1) {
    const base = EXTRA_ACCENT_SLOTS[index % EXTRA_ACCENT_SLOTS.length]!;
    const cycle = Math.floor(index / EXTRA_ACCENT_SLOTS.length);
    const shift = cycle * 2;
    extras.push(
      makeSlot(
        Math.min(96 - base.w, base.x + (cycle % 2 === 0 ? 0 : 1.5)),
        Math.min(96 - base.h, base.y + shift),
        base.w,
        base.h,
        base.rot + (cycle % 2 === 0 ? 0 : 1.5),
        9 + index,
        perSlot[index % perSlot.length]!,
        'accent',
      ),
    );
  }
  return extras;
}

export { resolveBagLayout, parseExplicitCapacityLiters, estimateBagBodyBoxFromAlpha } from './bagLayout';
export type { ResolvedBagLayout, BagLayoutItem, BagSizeClass, BagLayoutMode } from './bagLayout';
