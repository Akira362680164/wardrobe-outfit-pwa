/**
 * Low-resolution alpha occupancy masks and cumulative visibility geometry.
 *
 * The mask is a normalized NxN grid over the *whole image* (including
 * transparent padding), computed from locally decoded pixels in the browser
 * or provided synthetically in tests. It is never persisted or uploaded.
 * Visibility is evaluated through the exact final placement transform
 * (rotation + object-fit contain + frame centering) against the union of all
 * front layers, not pairwise rectangle overlap.
 */
import type { ImageForegroundBox } from '../contract';

export const ALPHA_MASK_SIZE = 40;
export const ALPHA_MASK_MIN_SIZE = 32;
export const ALPHA_MASK_MAX_SIZE = 64;
export const ALPHA_PIXEL_THRESHOLD = 8;
export const BOARD_WIDTH = 384;
export const BOARD_HEIGHT = 240;

export const COLLAGE_VISIBILITY_TARGETS = {
  main: 0.60,
  bag: 0.90,
  /** Search headroom above the hard thresholds to absorb grid/page variance. */
  safeMain: 0.65,
  safeBag: 0.95,
  key: 0.65,
  accessorySoft: 0.45,
} as const;

export interface AlphaMask {
  /** Grid cells per side (32–64 recommended). */
  size: number;
  /** Row-major occupancy bitmap, length size*size, >0 means opaque. */
  data: ArrayLike<number>;
}

export interface VisibilityItem {
  id?: string;
  category?: string;
  subcategory?: string;
  name?: string;
  alphaMask?: AlphaMask;
  foregroundBox?: ImageForegroundBox;
  imageWidth?: number;
  imageHeight?: number;
  width?: number;
  height?: number;
  hasImage?: boolean;
}

export interface VisibilityPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z?: number;
}

export interface ItemVisibility {
  itemIndex: number;
  role: string;
  visibility: number;
  keyVisibility: number;
  visibleCells: number;
  totalCells: number;
  clippedCells: number;
  maskSource: 'alpha' | 'bbox' | 'full';
}

export interface LayoutVisibilityResult {
  byIndex: Map<number, ItemVisibility>;
  worstMain: number;
  worstBag: number;
  worstAccessory: number;
  mainBelowTarget: number[];
  bagBelowTarget: number[];
  clipped: number[];
}

const MAIN_ROLES = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes']);

function validBox(box?: ImageForegroundBox): ImageForegroundBox | undefined {
  if (!box) return undefined;
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return undefined;
  if (box.x < 0 || box.y < 0 || box.x > 1 || box.y > 1 || box.w <= 0 || box.w > 1 || box.h <= 0 || box.h > 1) return undefined;
  if (box.x + box.w > 1.0001 || box.y + box.h > 1.0001) return undefined;
  if (box.fillRatio !== undefined && (!Number.isFinite(box.fillRatio) || box.fillRatio <= 0 || box.fillRatio > 1)) return undefined;
  return box;
}

export function isValidAlphaMask(mask: unknown): mask is AlphaMask {
  if (!mask || typeof mask !== 'object') return false;
  const candidate = mask as { size?: unknown; data?: unknown };
  if (typeof candidate.size !== 'number' || !Number.isInteger(candidate.size) || candidate.size < 8 || candidate.size > 128) return false;
  if (!candidate.data || typeof (candidate.data as { length?: unknown }).length !== 'number') return false;
  return (candidate.data as { length: number }).length === candidate.size * candidate.size;
}

export function createAlphaMaskFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  size = ALPHA_MASK_SIZE,
  alphaThreshold = ALPHA_PIXEL_THRESHOLD,
): AlphaMask | undefined {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return undefined;
  if (!Number.isInteger(size) || size < 8 || size > 128) return undefined;
  if (rgba.length < width * height * 4) return undefined;
  const data = new Uint8Array(size * size);
  let occupied = 0;
  // Sample bounded pixels; large images are scanned with a stride so mask
  // creation stays cheap while retaining silhouette occupancy.
  const maxScan = 1_200_000;
  const step = Math.max(1, Math.ceil((width * height) / maxScan));
  for (let p = 0; p < width * height; p += step) {
    const y = Math.floor(p / width);
    const x = p - y * width;
    if ((rgba[p * 4 + 3] ?? 0) <= alphaThreshold) continue;
    const gx = Math.min(size - 1, Math.floor((x * size) / width));
    const gy = Math.min(size - 1, Math.floor((y * size) / height));
    const index = gy * size + gx;
    if (data[index] === 0) {
      data[index] = 1;
      occupied += 1;
    }
  }
  if (occupied === 0) return undefined;
  return { size, data };
}

export function alphaMaskFromBox(box?: ImageForegroundBox, size = ALPHA_MASK_SIZE): AlphaMask {
  const data = new Uint8Array(size * size);
  const fg = validBox(box);
  if (!fg) {
    data.fill(1);
    return { size, data };
  }
  for (let gy = 0; gy < size; gy += 1) {
    const v = (gy + 0.5) / size;
    if (v < fg.y || v > fg.y + fg.h) continue;
    for (let gx = 0; gx < size; gx += 1) {
      const u = (gx + 0.5) / size;
      if (u < fg.x || u > fg.x + fg.w) continue;
      data[gy * size + gx] = 1;
    }
  }
  return { size, data };
}

export function fullAlphaMask(size = ALPHA_MASK_SIZE): AlphaMask {
  const data = new Uint8Array(size * size);
  data.fill(1);
  return { size, data };
}

export function resolveItemAlphaMask(item: VisibilityItem): { mask: AlphaMask; source: 'alpha' | 'bbox' | 'full' } {
  if (isValidAlphaMask(item.alphaMask)) return { mask: item.alphaMask, source: 'alpha' };
  const fg = validBox(item.foregroundBox);
  if (fg) return { mask: alphaMaskFromBox(fg), source: 'bbox' };
  return { mask: fullAlphaMask(), source: 'full' };
}

export interface PreparedAlphaMask {
  mask: AlphaMask;
  size: number;
  data: ArrayLike<number>;
  us: Float32Array;
  vs: Float32Array;
  keyFlags: Uint8Array;
  total: number;
  keyTotal: number;
  boundaryUs: Float32Array;
  boundaryVs: Float32Array;
  boundaryTotal: number;
}

const preparedMaskCache = new WeakMap<object, PreparedAlphaMask>();

export function prepareAlphaMask(mask: AlphaMask): PreparedAlphaMask {
  const cached = preparedMaskCache.get(mask);
  if (cached) return cached;
  const size = mask.size;
  const data = mask.data;
  const usList: number[] = [];
  const vsList: number[] = [];
  let minU = 1, maxU = 0, minV = 1, maxV = 0;
  for (let gy = 0; gy < size; gy += 1) {
    for (let gx = 0; gx < size; gx += 1) {
      if ((data[gy * size + gx] ?? 0) <= 0) continue;
      const u = (gx + 0.5) / size;
      const v = (gy + 0.5) / size;
      usList.push(u);
      vsList.push(v);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  const total = usList.length;
  const us = Float32Array.from(usList);
  const vs = Float32Array.from(vsList);
  const keyFlags = new Uint8Array(total);
  const spanU = Math.max(1e-6, maxU - minU);
  const spanV = Math.max(1e-6, maxV - minV);
  const keyMinU = minU + spanU * 0.2;
  const keyMaxU = maxU - spanU * 0.2;
  const keyMinV = minV + spanV * 0.2;
  const keyMaxV = maxV - spanV * 0.2;
  let keyTotal = 0;
  for (let i = 0; i < total; i += 1) {
    const u = us[i]!;
    const v = vs[i]!;
    if (u >= keyMinU && u <= keyMaxU && v >= keyMinV && v <= keyMaxV) {
      keyFlags[i] = 1;
      keyTotal += 1;
    }
  }
  if (keyTotal < Math.max(12, total * 0.12)) {
    keyFlags.fill(1);
    keyTotal = total;
  }
  // Silhouette boundary samples for compactness/gap metrics. Keep the set
  // small (<= 72 points) so candidate scoring stays cheap.
  const boundaryList: Array<[number, number]> = [];
  const occupied = (gx: number, gy: number) =>
    gx >= 0 && gy >= 0 && gx < size && gy < size && (data[gy * size + gx] ?? 0) > 0;
  for (let c = 0; c < total; c += 1) {
    const gx = Math.min(size - 1, Math.max(0, Math.floor(us[c]! * size)));
    const gy = Math.min(size - 1, Math.max(0, Math.floor(vs[c]! * size)));
    if (!(occupied(gx - 1, gy) && occupied(gx + 1, gy) && occupied(gx, gy - 1) && occupied(gx, gy + 1))) {
      boundaryList.push([us[c]!, vs[c]!]);
    }
  }
  if (!boundaryList.length) {
    for (let c = 0; c < total; c += 1) boundaryList.push([us[c]!, vs[c]!]);
  }
  const boundaryStride = Math.max(1, Math.ceil(boundaryList.length / 48));
  const sampledBoundary: Array<[number, number]> = [];
  for (let i = 0; i < boundaryList.length; i += boundaryStride) sampledBoundary.push(boundaryList[i]!);
  const boundaryUs = Float32Array.from(sampledBoundary.map(([u]) => u));
  const boundaryVs = Float32Array.from(sampledBoundary.map(([, v]) => v));
  const prepared: PreparedAlphaMask = {
    mask, size, data, us, vs, keyFlags, total, keyTotal,
    boundaryUs, boundaryVs, boundaryTotal: sampledBoundary.length,
  };
  preparedMaskCache.set(mask, prepared);
  return prepared;
}

function imageDimensions(item: VisibilityItem): { width: number; height: number } | undefined {
  const width = item.imageWidth ?? item.width;
  const height = item.imageHeight ?? item.height;
  if (typeof width !== 'number' || typeof height !== 'number' || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined;
  }
  return { width, height };
}

export interface RenderGeometry {
  cx: number;
  cy: number;
  cos: number;
  sin: number;
  dw: number;
  dh: number;
  invDw: number;
  invDh: number;
}

/** Exact board-space geometry for the final CSS transform (rotation around
 * the frame center + object-fit contain inside the placement frame). */
export function renderGeometryFor(
  item: VisibilityItem,
  placement: VisibilityPlacement,
  boardWidth = BOARD_WIDTH,
  boardHeight = BOARD_HEIGHT,
): RenderGeometry | undefined {
  if (![placement.x, placement.y, placement.w, placement.h].every(Number.isFinite)) return undefined;
  if (placement.w <= 0 || placement.h <= 0) return undefined;
  const fw = (placement.w / 100) * boardWidth;
  const fh = (placement.h / 100) * boardHeight;
  if (!(fw > 0) || !(fh > 0)) return undefined;
  const dims = imageDimensions(item);
  let dw = fw;
  let dh = fh;
  if (dims) {
    const scale = Math.min(fw / dims.width, fh / dims.height);
    dw = dims.width * scale;
    dh = dims.height * scale;
  }
  if (!(dw > 0) || !(dh > 0)) return undefined;
  const rad = ((placement.rot || 0) * Math.PI) / 180;
  return {
    cx: ((placement.x + placement.w / 2) / 100) * boardWidth,
    cy: ((placement.y + placement.h / 2) / 100) * boardHeight,
    cos: Math.cos(rad),
    sin: Math.sin(rad),
    dw,
    dh,
    invDw: 1 / dw,
    invDh: 1 / dh,
  };
}

export function evaluateLayoutVisibility(
  items: readonly VisibilityItem[],
  placements: readonly (VisibilityPlacement | undefined)[],
  roles: readonly string[],
  orderValues?: readonly number[],
  options: { mainTarget?: number; bagTarget?: number } = {},
): LayoutVisibilityResult {
  const mainTarget = options.mainTarget ?? COLLAGE_VISIBILITY_TARGETS.main;
  const bagTarget = options.bagTarget ?? COLLAGE_VISIBILITY_TARGETS.bag;
  const order = orderValues ?? placements.map((p, i) => p?.z ?? i);
  const byIndex = new Map<number, ItemVisibility>();
  const prepared = new Array<PreparedAlphaMask | undefined>(items.length);
  const sources = new Array<'alpha' | 'bbox' | 'full'>(items.length);
  const geometries = new Array<RenderGeometry | undefined>(items.length);
  const visibleItems: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const placement = placements[i];
    if (!placement || item.hasImage === false) continue;
    const resolved = resolveItemAlphaMask(item);
    const prep = prepareAlphaMask(resolved.mask);
    if (prep.total === 0) continue;
    const geometry = renderGeometryFor(item, placement);
    if (!geometry) continue;
    prepared[i] = prep;
    sources[i] = resolved.source;
    geometries[i] = geometry;
    visibleItems.push(i);
  }
  // Front layers ordered once; visibility compares against the OR-union of
  // every opaque front layer (not adjacent pairwise overlap).
  const frontLists = new Array<number[] | undefined>(items.length);
  for (const i of visibleItems) {
    const oi = order[i] ?? i;
    frontLists[i] = visibleItems.filter((j) => j !== i && (order[j] ?? j) > oi);
  }
  for (const i of visibleItems) {
    const prep = prepared[i]!;
    const geometry = geometries[i]!;
    const fronts = frontLists[i]!;
    const frontData = fronts.map((j) => ({
      mask: prepared[j]!,
      g: geometries[j]!,
    }));
    let visible = 0;
    let clipped = 0;
    let keyVisible = 0;
    const { us, vs, keyFlags, total, keyTotal } = prep;
    for (let c = 0; c < total; c += 1) {
      const lx = (us[c]! - 0.5) * geometry.dw;
      const ly = (vs[c]! - 0.5) * geometry.dh;
      const bx = geometry.cx + geometry.cos * lx - geometry.sin * ly;
      const by = geometry.cy + geometry.sin * lx + geometry.cos * ly;
      if (bx < 0 || bx > BOARD_WIDTH || by < 0 || by > BOARD_HEIGHT) {
        clipped += 1;
        continue;
      }
      let covered = false;
      for (const front of frontData) {
        const g = front.g;
        const dx = bx - g.cx;
        const dy = by - g.cy;
        const fx = g.cos * dx + g.sin * dy;
        const fy = -g.sin * dx + g.cos * dy;
        const u = 0.5 + fx * g.invDw;
        const v = 0.5 + fy * g.invDh;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const frontPrepared = front.mask;
        const ix = Math.min(frontPrepared.size - 1, (u * frontPrepared.size) | 0);
        const iy = Math.min(frontPrepared.size - 1, (v * frontPrepared.size) | 0);
        if ((frontPrepared.data[iy * frontPrepared.size + ix] ?? 0) > 0) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        visible += 1;
        if (keyFlags[c]) keyVisible += 1;
      }
    }
    const visibility = visible / total;
    const keyVisibility = keyTotal > 0 ? keyVisible / keyTotal : visibility;
    byIndex.set(i, {
      itemIndex: i,
      role: roles[i] ?? 'other',
      visibility,
      keyVisibility,
      visibleCells: visible,
      totalCells: total,
      clippedCells: clipped,
      maskSource: sources[i]!,
    });
  }
  let worstMain = 1;
  let worstBag = 1;
  let worstAccessory = 1;
  const mainBelowTarget: number[] = [];
  const bagBelowTarget: number[] = [];
  const clipped: number[] = [];
  for (const stat of byIndex.values()) {
    if (stat.clippedCells > 0) clipped.push(stat.itemIndex);
    if (MAIN_ROLES.has(stat.role)) {
      worstMain = Math.min(worstMain, stat.visibility);
      if (stat.visibility < mainTarget) mainBelowTarget.push(stat.itemIndex);
    } else if (stat.role === 'bag') {
      worstBag = Math.min(worstBag, stat.visibility);
      if (stat.visibility < bagTarget) bagBelowTarget.push(stat.itemIndex);
    } else {
      worstAccessory = Math.min(worstAccessory, stat.visibility);
    }
  }
  return { byIndex, worstMain, worstBag, worstAccessory, mainBelowTarget, bagBelowTarget, clipped };
}

export function visibilityRoleTarget(role: string): number {
  if (role === 'bag') return COLLAGE_VISIBILITY_TARGETS.bag;
  if (MAIN_ROLES.has(role)) return COLLAGE_VISIBILITY_TARGETS.main;
  return COLLAGE_VISIBILITY_TARGETS.accessorySoft;
}

export function isMainVisibilityRole(role: string): boolean {
  return MAIN_ROLES.has(role);
}
