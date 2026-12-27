/**
 * M3 scene scoring, alpha-mask geometry and hard-gate evaluation.
 *
 * Pure TypeScript only: all measurements use real normalized alpha occupancy
 * grids (optionally mapped through `alphaMask.box`), never rectangles in place
 * of visible alpha. Missing/unreadable masks fall back to a flagged estimate.
 */
import type {
  CollageEmphasis,
  CollagePlacement,
  CollageRole,
  ImageForegroundBox,
  LayoutBodyZone,
  LayoutItem,
} from './collageLayout';
import { measureBoardBalance, type BoardBalance } from './collageBalance';
import type { NaturalBagMode, NaturalItem } from './collageNatural';

export const SCENE_BOARD_W = 384;
export const SCENE_BOARD_H = 240;
export const SCENE_MARGIN = 6;
// Optical breathing room is optional. It never raises the six-pixel hard
// margin, nor does it permit shrinking an individual layer or accessory.
export const SCENE_PREFERRED_INSET = 12;
export const SCENE_SAFE_HALF_W = 138;
export const SCENE_SAFE_HALF_H = 66;
export const SCENE_SAFE_RADIUS = 52;
export const SCENE_ORDINARY_MAX_SCALE = 1.12;
export const SCENE_ACCESSORY_MAX_SCALE = 1.35;
export const SCENE_MIN_SCALE = 0.52;
export const SCENE_PREFERRED_MIN = 0.65;
export const SCENE_PREFERRED_MAX = 1.05;
export const GAP_TARGET_PX = 11.52;
export const GAP_REJECT_PX = 19.2;
export const CONTACT_MIN_PX = 4;

export const SCENE_BUDGET = {
  maxInitialCandidates: 8,
  maxCoarseEvals: 136,
  maxFineEvals: 4,
} as const;

export const SCENE_SCORE_WEIGHTS = {
  groupGap: 24,
  groupOverlap: 19,
  keyRegion: 15,
  whitespace: 12,
  visualWeight: 10,
  scale: 8,
  stability: 7,
  visibilityMargin: 5,
} as const;

export const SCENE_VISIBILITY_TARGETS = {
  mainGate: 0.60,
  mainTarget: 0.65,
  bagGate: 0.90,
  bagTarget: 0.95,
  accessoryGate: 0.45,
  accessoryTarget: 0.70,
  keyGate: 0.45,
  keyTarget: 0.65,
  bagKeyTarget: 0.90,
} as const;

export interface ImageDims {
  w: number;
  h: number;
}

export type SceneBagTier = 'large' | 'medium' | 'small';

export interface EntityMask {
  size: number;
  data: ArrayLike<number>;
  /** Normalized image-space sub-box covered by the grid. */
  box: ImageForegroundBox;
  source: 'alpha' | 'estimated-foreground' | 'estimated-full';
}

export interface PointSet {
  fine: Float32Array;
  coarse: Float32Array;
  fineTotal: number;
  coarseTotal: number;
  keyFine: Uint8Array;
  keyCoarse: Uint8Array;
  keyFineTotal: number;
  keyCoarseTotal: number;
}

export interface SceneAtom {
  item: LayoutItem;
  index: number;
  orderIndex: number;
  key: string;
  label: string;
  role: CollageRole;
  zone: LayoutBodyZone;
  natural: NaturalItem;
  frameW: number;
  frameH: number;
  anchorCx: number;
  anchorCy: number;
  fgCx: number;
  fgCy: number;
  fgW: number;
  fgH: number;
  bodyW: number;
  bodyH: number;
  fgOffsetX: number;
  fgOffsetY: number;
  imageDims?: ImageDims;
  mask: EntityMask;
  entity: PointSet;
  centerU: number;
  centerV: number;
  body: PointSet;
  boundary: Float32Array;
  boundaryTotal: number;
  boundarySpacing: number;
  area: number;
  bodyArea: number;
  isBag: boolean;
  bagTier?: SceneBagTier;
  bagMode?: NaturalBagMode;
  isTallBoot: boolean;
  isSockLike: boolean;
  keyRegion: 'collar' | 'waist' | 'bag-body' | 'center';
  keyTarget: number;
  keyConfidence: boolean;
}

export interface BoardMeta {
  topology: string;
  upperOrder: number[];
  lowerOrder: number[];
  upperCluster: number[];
  uppers: number[];
  onePieces: number[];
  lowers: number[];
  shoes: number[];
  bags: number[];
  primaryBridge: number | null;
  smallBags: number[];
  sideBags: number[];
  accOrder: number[];
  hosts: Record<number, number | null>;
  hasGarments: boolean;
}

const FULL_BOX: ImageForegroundBox = { x: 0, y: 0, w: 1, h: 1 };
const EPS = 1e-9;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function usableBox(box?: ImageForegroundBox): ImageForegroundBox | undefined {
  if (!box) return undefined;
  const { x, y, w, h, fillRatio } = box;
  if (![x, y, w, h].every(Number.isFinite)) return undefined;
  if (x < 0 || y < 0 || x > 1 || y > 1 || w <= 0 || h <= 0 || w > 1 || h > 1) return undefined;
  if (x + w > 1.0001 || y + h > 1.0001) return undefined;
  if (fillRatio !== undefined && (!Number.isFinite(fillRatio) || fillRatio <= 0 || fillRatio > 1)) return undefined;
  return box;
}

export function imagePixelSize(item: LayoutItem): ImageDims | undefined {
  const pairs: Array<[number | undefined, number | undefined]> = [
    [item.imageWidth, item.imageHeight],
    [item.width, item.height],
  ];
  for (const [w, h] of pairs) {
    if (typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      return { w, h };
    }
  }
  return undefined;
}

interface AlphaMaskLike {
  size: number;
  data: ArrayLike<number>;
  box?: ImageForegroundBox;
}

function validAlphaMask(raw: unknown): raw is AlphaMaskLike {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as { size?: unknown; data?: unknown };
  if (typeof candidate.size !== 'number' || !Number.isInteger(candidate.size) || candidate.size < 8 || candidate.size > 128) return false;
  if (!candidate.data || typeof (candidate.data as { length?: unknown }).length !== 'number') return false;
  return (candidate.data as { length: number }).length === candidate.size * candidate.size;
}

function pointInBox(u: number, v: number, box: ImageForegroundBox): boolean {
  return u >= box.x - EPS && u <= box.x + box.w + EPS && v >= box.y - EPS && v <= box.y + box.h + EPS;
}

function buildPointSet(fine: Float32Array, keyBox: ImageForegroundBox, maxCoarse: number): PointSet {
  const total = fine.length >> 1;
  const stride = Math.max(1, Math.ceil(Math.max(1, total) / maxCoarse));
  const coarseList: number[] = [];
  for (let i = 0; i < total; i += stride) {
    coarseList.push(fine[i * 2]!, fine[i * 2 + 1]!);
  }
  const coarse = Float32Array.from(coarseList);
  const coarseTotal = coarseList.length >> 1;
  const keyFine = new Uint8Array(total);
  const keyCoarse = new Uint8Array(coarseTotal);
  let keyFineTotal = 0;
  let keyCoarseTotal = 0;
  for (let i = 0; i < total; i += 1) {
    if (pointInBox(fine[i * 2]!, fine[i * 2 + 1]!, keyBox)) {
      keyFine[i] = 1;
      keyFineTotal += 1;
    }
  }
  for (let i = 0; i < coarseTotal; i += 1) {
    if (pointInBox(coarse[i * 2]!, coarse[i * 2 + 1]!, keyBox)) {
      keyCoarse[i] = 1;
      keyCoarseTotal += 1;
    }
  }
  return { fine, coarse, fineTotal: total, coarseTotal, keyFine, keyCoarse, keyFineTotal, keyCoarseTotal };
}

function perimeterPoints(box: ImageForegroundBox, wPx: number, hPx: number, count: number): { points: Float32Array; perimeter: number } {
  const perimeter = 2 * (wPx + hPx);
  const points = new Float32Array(count * 2);
  for (let i = 0; i < count; i += 1) {
    let d = ((i + 0.5) / count) * perimeter;
    let u: number;
    let v: number;
    if (d < wPx) {
      u = box.x + (d / wPx) * box.w;
      v = box.y;
    } else if ((d -= wPx) < hPx) {
      u = box.x + box.w;
      v = box.y + (d / hPx) * box.h;
    } else if ((d -= hPx) < wPx) {
      u = box.x + box.w - (d / wPx) * box.w;
      v = box.y + box.h;
    } else {
      d -= wPx;
      u = box.x;
      v = box.y + box.h - (d / hPx) * box.h;
    }
    points[i * 2] = u;
    points[i * 2 + 1] = v;
  }
  return { points, perimeter };
}

// Sample exposed edges by arc length in natural units. Clipping the source
// mask to the bag body first excludes both empty corners and loose handles.
function alphaBoundaryPoints(mask: EntityMask, frameW: number, frameH: number, region: ImageForegroundBox) {
  const { size, data, box } = mask;
  const du = box.w / size, dv = box.h / size;
  const x0 = Math.max(0, Math.ceil((region.x - box.x) / du - .5));
  const y0 = Math.max(0, Math.ceil((region.y - box.y) / dv - .5));
  const x1 = Math.min(size, Math.ceil((region.x + region.w - box.x) / du - .5));
  const y1 = Math.min(size, Math.ceil((region.y + region.h - box.y) / dv - .5));
  const dx = frameW * du, dy = frameH * dv;
  const edges: number[] = [];
  let length = 0;
  const edge = (x: number, y: number, w: number) => {
    length += w;
    edges.push(box.x + x * du, box.y + y * dv, length);
  };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * size + x;
      if (!data[i]) continue;
      if (x === x0 || !data[i - 1]) edge(x, y + .5, dy);
      if (x === x1 - 1 || !data[i + 1]) edge(x + 1, y + .5, dy);
      if (y === y0 || !data[i - size]) edge(x + .5, y, dx);
      if (y === y1 - 1 || !data[i + size]) edge(x + .5, y + 1, dx);
    }
  }
  if (!edges.length || !(length > 0)) return undefined;
  const count = Math.min(128, edges.length / 3);
  const points = new Float32Array(count * 2);
  const spacing = length / count;
  for (let j = 0, i = 0; j < count; j++) {
    while (edges[i + 2]! < (j + .5) * spacing && i + 3 < edges.length) i += 3;
    points[j * 2] = edges[i]!;
    points[j * 2 + 1] = edges[i + 1]!;
  }
  return { points, perimeter: length };
}

export interface CreateAtomInput {
  item: LayoutItem;
  index: number;
  orderIndex: number;
  key: string;
  label: string;
  role: CollageRole;
  zone: LayoutBodyZone;
  natural: NaturalItem;
  bagTier?: SceneBagTier;
  isTallBoot: boolean;
  isSockLike: boolean;
}

export function createSceneAtom(input: CreateAtomInput): { atom: SceneAtom; reasons: string[] } {
  const { item, natural, role, label } = input;
  const reasons: string[] = [];
  const isBag = role === 'bag';
  const fg = natural.foreground;
  const body = natural.body;
  const frameW = natural.frameW;
  const frameH = natural.frameH;

  let mask: EntityMask | undefined;
  const raw = item.alphaMask as unknown;
  if (raw !== undefined && raw !== null) {
    if (!validAlphaMask(raw)) {
      reasons.push(`mask-invalid:${label}`);
    } else {
      let box: ImageForegroundBox = FULL_BOX;
      let boxOk = true;
      if (raw.box !== undefined) {
        const checked = usableBox(raw.box);
        if (!checked) {
          boxOk = false;
          reasons.push(`mask-box-invalid:${label}`);
        } else {
          box = checked;
        }
      }
      if (boxOk) {
        let occupied = false;
        const cells = raw.size * raw.size;
        for (let i = 0; i < cells; i += 1) {
          if ((raw.data[i] ?? 0) > 0) {
            occupied = true;
            break;
          }
        }
        if (!occupied) {
          reasons.push(`mask-empty:${label}`);
        } else {
          mask = { size: raw.size, data: raw.data, box, source: 'alpha' };
        }
      }
    }
  }
  if (!mask) {
    const fgBox = usableBox(item.foregroundBox);
    const size = 16;
    const data = new Uint8Array(size * size);
    data.fill(1);
    if (fgBox) {
      mask = { size, data, box: fgBox, source: 'estimated-foreground' };
      reasons.push(`mask-estimated:${label}`);
    } else {
      mask = { size, data, box: FULL_BOX, source: 'estimated-full' };
      reasons.push(`mask-estimated-full:${label}`);
    }
  }

  const fgCx = fg.x + fg.w / 2;
  const fgCy = fg.y + fg.h / 2;
  const anchorCx = isBag ? body.x + body.w / 2 : fgCx;
  const anchorCy = isBag ? body.y + body.h / 2 : fgCy;
  const fgW = fg.w * frameW;
  const fgH = fg.h * frameH;
  const bodyW = body.w * frameW;
  const bodyH = body.h * frameH;

  // Key region (normalized image coordinates).
  let keyBox: ImageForegroundBox;
  let keyRegion: SceneAtom['keyRegion'];
  if (isBag) {
    keyRegion = 'bag-body';
    keyBox = { x: body.x + 0.25 * body.w, y: body.y + 0.25 * body.h, w: body.w * 0.5, h: body.h * 0.5 };
  } else if (role === 'outer' || role === 'top' || role === 'one_piece') {
    keyRegion = 'collar';
    keyBox = { x: fg.x + 0.22 * fg.w, y: fg.y, w: fg.w * 0.56, h: fg.h * 0.25 };
  } else if (role === 'bottom') {
    keyRegion = 'waist';
    keyBox = { x: fg.x + 0.22 * fg.w, y: fg.y, w: fg.w * 0.56, h: fg.h * 0.18 };
  } else {
    keyRegion = 'center';
    keyBox = { x: fg.x + 0.2 * fg.w, y: fg.y + 0.2 * fg.h, w: fg.w * 0.6, h: fg.h * 0.6 };
  }

  // Entity samples from the normalized mask grid.
  const fineList: number[] = [];
  const size = mask.size;
  for (let gy = 0; gy < size; gy += 1) {
    for (let gx = 0; gx < size; gx += 1) {
      if ((mask.data[gy * size + gx] ?? 0) <= 0) continue;
      fineList.push(
        mask.box.x + ((gx + 0.5) / size) * mask.box.w,
        mask.box.y + ((gy + 0.5) / size) * mask.box.h,
      );
    }
  }
  const entityFine = Float32Array.from(fineList);
  const entity = buildPointSet(entityFine, keyBox, 96);
  let centerU = 0, centerV = 0;
  for (let i = 0; i < entityFine.length; i += 2) {
    centerU += entityFine[i]!;
    centerV += entityFine[i + 1]!;
  }
  centerU = entity.fineTotal ? centerU / entity.fineTotal : anchorCx;
  centerV = entity.fineTotal ? centerV / entity.fineTotal : anchorCy;
  const cellNormArea = (mask.box.w * mask.box.h) / (size * size);
  const area = entity.fineTotal * cellNormArea * frameW * frameH;

  let bodyPoints: PointSet;
  let bodyArea: number;
  if (!isBag) {
    bodyPoints = entity;
    bodyArea = area;
  } else {
    const filtered: number[] = [];
    for (let i = 0; i < entity.fineTotal; i += 1) {
      const u = entity.fine[i * 2]!;
      const v = entity.fine[i * 2 + 1]!;
      if (pointInBox(u, v, body)) filtered.push(u, v);
    }
    const useFiltered = filtered.length / 2 >= Math.max(6, Math.ceil(entity.fineTotal * 0.12));
    if (useFiltered) {
      bodyPoints = buildPointSet(Float32Array.from(filtered), keyBox, 64);
      bodyArea = bodyPoints.fineTotal * cellNormArea * frameW * frameH;
    } else {
      const gs = 10;
      const grid: number[] = [];
      for (let gy = 0; gy < gs; gy += 1) {
        for (let gx = 0; gx < gs; gx += 1) {
          grid.push(body.x + ((gx + 0.5) / gs) * body.w, body.y + ((gy + 0.5) / gs) * body.h);
        }
      }
      bodyPoints = buildPointSet(Float32Array.from(grid), keyBox, 64);
      bodyArea = body.w * body.h * frameW * frameH;
    }
  }

  let keyConfidence: boolean;
  if (isBag) {
    keyConfidence = bodyPoints.keyFineTotal >= Math.max(4, Math.ceil(bodyPoints.fineTotal * 0.08));
  } else if (entity.fineTotal <= 8) {
    keyConfidence = entity.keyFineTotal >= Math.ceil(entity.fineTotal * 0.5);
  } else {
    keyConfidence = entity.keyFineTotal >= Math.max(4, Math.ceil(entity.fineTotal * 0.05));
  }

  const region = isBag ? body : fg;
  const sampled = (mask.source === 'alpha' && alphaBoundaryPoints(mask, frameW, frameH, region))
    || perimeterPoints(region, region.w * frameW, region.h * frameH, 32);
  const boundary = sampled.points;
  const boundaryTotal = boundary.length >> 1;
  const boundarySpacing = sampled.perimeter / boundaryTotal;

  const keyTarget = isBag ? SCENE_VISIBILITY_TARGETS.bagKeyTarget : SCENE_VISIBILITY_TARGETS.keyTarget;

  const atom: SceneAtom = {
    item,
    index: input.index,
    orderIndex: input.orderIndex,
    key: input.key,
    label,
    role,
    zone: input.zone,
    natural,
    frameW,
    frameH,
    anchorCx,
    anchorCy,
    fgCx,
    fgCy,
    fgW,
    fgH,
    bodyW,
    bodyH,
    fgOffsetX: (fgCx - anchorCx) * frameW,
    fgOffsetY: (fgCy - anchorCy) * frameH,
    imageDims: imagePixelSize(item),
    mask,
    entity, centerU, centerV,
    body: bodyPoints,
    boundary,
    boundaryTotal,
    boundarySpacing,
    area,
    bodyArea,
    isBag,
    bagTier: input.bagTier,
    bagMode: natural.bagMode,
    isTallBoot: input.isTallBoot,
    isSockLike: input.isSockLike,
    keyRegion,
    keyTarget,
    keyConfidence,
  };
  return { atom, reasons };
}

export function maskOccupiedAt(mask: EntityMask, u: number, v: number): boolean {
  const b = mask.box;
  if (u < b.x - EPS || u > b.x + b.w + EPS || v < b.y - EPS || v > b.y + b.h + EPS) return false;
  let gx = Math.floor(((u - b.x) / b.w) * mask.size);
  let gy = Math.floor(((v - b.y) / b.h) * mask.size);
  if (gx < 0) gx = 0;
  if (gy < 0) gy = 0;
  if (gx >= mask.size) gx = mask.size - 1;
  if (gy >= mask.size) gy = mask.size - 1;
  return (mask.data[gy * mask.size + gx] ?? 0) > 0;
}

export interface PlacedGeom {
  cx: number;
  cy: number;
  cos: number;
  sin: number;
  dw: number;
  dh: number;
  fw: number;
  fh: number;
  invDw: number;
  invDh: number;
}

export function geometryAt(atom: SceneAtom, ax: number, ay: number, s: number, rot: number): PlacedGeom {
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fw = atom.frameW * s;
  const fh = atom.frameH * s;
  const ox = (0.5 - atom.anchorCx) * fw;
  const oy = (0.5 - atom.anchorCy) * fh;
  const cx = ax + cos * ox - sin * oy;
  const cy = ay + sin * ox + cos * oy;
  let dw = fw;
  let dh = fh;
  if (atom.imageDims) {
    const k = Math.min(fw / atom.imageDims.w, fh / atom.imageDims.h);
    dw = atom.imageDims.w * k;
    dh = atom.imageDims.h * k;
  }
  return { cx, cy, cos, sin, dw, dh, fw, fh, invDw: 1 / dw, invDh: 1 / dh };
}

export function imageToBoard(g: PlacedGeom, u: number, v: number): [number, number] {
  const lx = (u - 0.5) * g.dw;
  const ly = (v - 0.5) * g.dh;
  return [g.cx + g.cos * lx - g.sin * ly, g.cy + g.sin * lx + g.cos * ly];
}

export function boardToImage(g: PlacedGeom, bx: number, by: number): [number, number] {
  const dx = bx - g.cx;
  const dy = by - g.cy;
  const lx = g.cos * dx + g.sin * dy;
  const ly = -g.sin * dx + g.cos * dy;
  return [0.5 + lx * g.invDw, 0.5 + ly * g.invDh];
}

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface SceneRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export function fgRectAt(atom: SceneAtom, pos: readonly [number, number], s = 1): SceneRect {
  const cx = pos[0] + atom.fgOffsetX * s;
  const cy = pos[1] + atom.fgOffsetY * s;
  const w = atom.fgW * s;
  const h = atom.fgH * s;
  return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2, cx, cy, w, h };
}

export function bodyRectAt(atom: SceneAtom, pos: readonly [number, number], s = 1): SceneRect {
  if (!atom.isBag) return fgRectAt(atom, pos, s);
  const w = atom.bodyW * s;
  const h = atom.bodyH * s;
  return { left: pos[0] - w / 2, top: pos[1] - h / 2, right: pos[0] + w / 2, bottom: pos[1] + h / 2, cx: pos[0], cy: pos[1], w, h };
}

export function atomKeyRectAt(atom: SceneAtom, pos: readonly [number, number], s = 1): SceneRect {
  if (atom.isBag) {
    const b = bodyRectAt(atom, pos, s);
    return {
      left: b.left + 0.25 * b.w,
      right: b.left + 0.75 * b.w,
      top: b.top + 0.25 * b.h,
      bottom: b.top + 0.75 * b.h,
      cx: b.cx,
      cy: b.cy,
      w: b.w * 0.5,
      h: b.h * 0.5,
    };
  }
  const r = fgRectAt(atom, pos, s);
  let x0 = 0.22;
  let x1 = 0.78;
  let y0 = 0;
  let y1 = 0.25;
  if (atom.keyRegion === 'waist') y1 = 0.18;
  else if (atom.keyRegion === 'center') {
    x0 = 0.2;
    x1 = 0.8;
    y0 = 0.2;
    y1 = 0.8;
  }
  return {
    left: r.left + x0 * r.w,
    right: r.left + x1 * r.w,
    top: r.top + y0 * r.h,
    bottom: r.top + y1 * r.h,
    cx: r.left + ((x0 + x1) / 2) * r.w,
    cy: r.top + ((y0 + y1) / 2) * r.h,
    w: (x1 - x0) * r.w,
    h: (y1 - y0) * r.h,
  };
}

export function rectOverlapArea(a: SceneRect, b: SceneRect): number {
  const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

export function rectGap(a: SceneRect, b: SceneRect): number {
  const dx = Math.max(0, a.left - b.right, b.left - a.right);
  const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom);
  return Math.hypot(dx, dy);
}

function imageBoxBounds(g: PlacedGeom, box: ImageForegroundBox): Bounds {
  const pts: Array<[number, number]> = [
    imageToBoard(g, box.x, box.y),
    imageToBoard(g, box.x + box.w, box.y),
    imageToBoard(g, box.x + box.w, box.y + box.h),
    imageToBoard(g, box.x, box.y + box.h),
  ];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

function insideBodyBox(atom: SceneAtom, u: number, v: number): boolean {
  return pointInBox(u, v, atom.natural.body);
}

export interface PlacedItem {
  atom: SceneAtom;
  placement: CollagePlacement;
  anchorX: number;
  anchorY: number;
  geom: PlacedGeom;
  z: number;
  scale: number;
  entityBounds: Bounds;
  contactBounds: Bounds;
}

function emphasisFor(role: CollageRole): CollageEmphasis {
  if (role === 'outer' || role === 'one_piece') return 'hero';
  if (role === 'top' || role === 'bottom') return 'secondary';
  return 'accent';
}

export function makePlacement(
  atom: SceneAtom,
  ax: number,
  ay: number,
  s: number,
  rot: number,
  z: number,
): { placement: CollagePlacement; geom: PlacedGeom } {
  const geom = geometryAt(atom, ax, ay, s, rot);
  const fw = atom.frameW * s;
  const fh = atom.frameH * s;
  const w = (fw / SCENE_BOARD_W) * 100;
  const h = (fh / SCENE_BOARD_H) * 100;
  const x = ((geom.cx - fw / 2) / SCENE_BOARD_W) * 100;
  const y = ((geom.cy - fh / 2) / SCENE_BOARD_H) * 100;
  const placement: CollagePlacement = {
    itemIndex: atom.index,
    slotIndex: atom.orderIndex,
    x,
    y,
    w,
    h,
    rot,
    z,
    role: atom.role,
    emphasis: emphasisFor(atom.role),
  };
  return { placement, geom };
}

export function inSafeZone(x: number, y: number): boolean {
  const dx = Math.max(Math.abs(x - SCENE_BOARD_W / 2) - SCENE_SAFE_HALF_W, 0);
  const dy = Math.max(Math.abs(y - SCENE_BOARD_H / 2) - SCENE_SAFE_HALF_H, 0);
  return dx * dx + dy * dy <= SCENE_SAFE_RADIUS * SCENE_SAFE_RADIUS + 1e-6;
}

export interface NaturalBoardFrame {
  bounds: Bounds;
  spanW: number;
  spanH: number;
  corners: Float64Array;
  centroid: [number, number];
}

// A wishlist candidate kept outside the owned layer order is a neutral
// side-by-side product: it has no inner/outer slot and never enters the owned
// z-rank sequence.
function isNeutralWishlistCandidate(atom: SceneAtom, meta: BoardMeta): boolean {
  const id = atom.item.id;
  if (typeof id !== 'string' || !id.startsWith('wishlist/')) return false;
  if (atom.role === 'bottom') return !meta.lowerOrder.includes(atom.orderIndex);
  if (atom.role === 'outer' || atom.role === 'top') {
    return !meta.upperOrder.includes(atom.orderIndex) &&
      !meta.upperCluster.includes(atom.orderIndex);
  }
  return false;
}

// Angle is part of the solved transform. Both fitting and scoring consume
// it, so neither the final CSS nor a pointer handler has to add a correction.
export function placementAngle(atom: SceneAtom, meta: BoardMeta): number {
  if (isNeutralWishlistCandidate(atom, meta)) return atom.role === 'bottom' ? -2.5 : 2.5;
  if (!meta.hasGarments) return 0;
  const index = atom.orderIndex;
  if (meta.upperOrder.length + meta.lowerOrder.length + meta.onePieces.length === 1 &&
      !meta.shoes.length && !meta.bags.length && !meta.accOrder.length) return 0;
  switch (atom.role) {
    case 'outer':
    case 'top': {
      const rank = meta.upperOrder.indexOf(index);
      if (atom.fgH > 200) return -2;
      if (meta.upperOrder.length === 2) return rank === 0 ? -4 : -1.5;
      return -3 + 5 * rank / Math.max(1, meta.upperOrder.length - 1);
    }
    case 'bottom': return meta.lowerOrder.indexOf(index) === 0 ? 4 : 1.5;
    case 'one_piece': return -1;
    case 'bag': return atom.bagTier === 'small' ? -2.5 : 0;
    case 'shoes': return atom.isTallBoot ? 1 : 2;
    case 'hat': return -4;
    default: return 0;
  }
}

export function computeNaturalBoardFrame(
  atoms: readonly SceneAtom[],
  ids: readonly number[],
  positions: ReadonlyMap<number, readonly [number, number]>,
  meta: BoardMeta,
): NaturalBoardFrame {
  let fx0 = Infinity;
  let fy0 = Infinity;
  let fx1 = -Infinity;
  let fy1 = -Infinity;
  const cornerList: number[] = [];
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;
  for (const id of ids) {
    const atom = atoms[id]!;
    const pos = positions.get(id) ?? [0, 0];
    const g = geometryAt(atom, pos[0], pos[1], 1, placementAngle(atom, meta));
    const fg = atom.natural.foreground;
    const fgPts: Array<[number, number]> = [
      imageToBoard(g, fg.x, fg.y),
      imageToBoard(g, fg.x + fg.w, fg.y),
      imageToBoard(g, fg.x + fg.w, fg.y + fg.h),
      imageToBoard(g, fg.x, fg.y + fg.h),
    ];
    for (const [x, y] of fgPts) {
      if (x < fx0) fx0 = x;
      if (x > fx1) fx1 = x;
      if (y < fy0) fy0 = y;
      if (y > fy1) fy1 = y;
      cornerList.push(x, y);
    }
    const body = atom.natural.body;
    const bodyPts: Array<[number, number]> = [
      imageToBoard(g, body.x, body.y),
      imageToBoard(g, body.x + body.w, body.y),
      imageToBoard(g, body.x + body.w, body.y + body.h),
      imageToBoard(g, body.x, body.y + body.h),
    ];
    for (const [x, y] of bodyPts) cornerList.push(x, y);
    const [mx, my] = imageToBoard(g, atom.centerU, atom.centerV);
    sumX += mx * atom.area;
    sumY += my * atom.area;
    sumW += atom.area;
  }
  if (!Number.isFinite(fx0) || !Number.isFinite(fy0) || !Number.isFinite(fx1) || !Number.isFinite(fy1)) {
    fx0 = 0;
    fy0 = 0;
    fx1 = 1;
    fy1 = 1;
  }
  const centroid: [number, number] = sumW > 0 ? [sumX / sumW, sumY / sumW] : [0, 0];
  if (ids.length === 1 && atoms[ids[0]!]!.isBag) {
    // Give a single bag equal room on both sides of its body. A long handle
    // should reduce the available common scale, not move the body off center.
    const [x, y] = positions.get(ids[0]!)!;
    centroid[0] = x; centroid[1] = y;
    const halfW = Math.max(fx1 - x, x - fx0), halfH = Math.max(fy1 - y, y - fy0);
    fx0 = x - halfW; fx1 = x + halfW; fy0 = y - halfH; fy1 = y + halfH;
  }
  return {
    bounds: { x0: fx0, y0: fy0, x1: fx1, y1: fy1 },
    spanW: Math.max(0, fx1 - fx0),
    spanH: Math.max(0, fy1 - fy0),
    corners: Float64Array.from(cornerList),
    centroid,
  };
}

export function boardTranslationFor(bounds: Bounds, centroid: readonly [number, number], s: number): [number, number] {
  const idealX = SCENE_BOARD_W / 2 - s * centroid[0];
  const idealY = SCENE_BOARD_H / 2 - s * centroid[1];
  // Keep the centroid inside its preferred band even for asymmetric stacks.
  const inset = (size: number, a: number, b: number, center: number, band: number) =>
    Math.max(SCENE_MARGIN, Math.min(SCENE_PREFERRED_INSET, (size - s * (b - a)) / 2,
      band * size - s * Math.max(center - a, b - center)));
  const mx = inset(SCENE_BOARD_W, bounds.x0, bounds.x1, centroid[0], .57);
  const my = inset(SCENE_BOARD_H, bounds.y0, bounds.y1, centroid[1], .59);
  const minTx = mx - s * bounds.x0;
  const maxTx = SCENE_BOARD_W - mx - s * bounds.x1;
  const minTy = my - s * bounds.y0;
  const maxTy = SCENE_BOARD_H - my - s * bounds.y1;
  let tx: number;
  let ty: number;
  if (minTx <= maxTx) tx = clamp(idealX, minTx, maxTx);
  else tx = (SCENE_BOARD_W - s * (bounds.x0 + bounds.x1)) / 2;
  if (minTy <= maxTy) ty = clamp(idealY, minTy, maxTy);
  else ty = (SCENE_BOARD_H - s * (bounds.y0 + bounds.y1)) / 2;
  return [tx, ty];
}

export function boardFitsAtScale(frame: NaturalBoardFrame, s: number): boolean {
  if (!(s > 0) || !Number.isFinite(s)) return false;
  const [tx, ty] = boardTranslationFor(frame.bounds, frame.centroid, s);
  const b = frame.bounds;
  if (
    tx + s * b.x0 < SCENE_MARGIN - 1e-5 ||
    tx + s * b.x1 > SCENE_BOARD_W - SCENE_MARGIN + 1e-5 ||
    ty + s * b.y0 < SCENE_MARGIN - 1e-5 ||
    ty + s * b.y1 > SCENE_BOARD_H - SCENE_MARGIN + 1e-5
  ) {
    return false;
  }
  const corners = frame.corners;
  for (let i = 0; i < corners.length; i += 2) {
    const x = tx + s * corners[i]!;
    const y = ty + s * corners[i + 1]!;
    if (!inSafeZone(x, y)) return false;
  }
  return true;
}

export function placeBoardItems(
  atoms: readonly SceneAtom[],
  ids: readonly number[],
  positions: ReadonlyMap<number, readonly [number, number]>,
  meta: BoardMeta,
  frame: NaturalBoardFrame,
  s: number,
): PlacedItem[] {
  const [tx, ty] = boardTranslationFor(frame.bounds, frame.centroid, s);
  const upperRank = new Map<number, number>();
  meta.upperOrder.forEach((id, i) => upperRank.set(id, i));
  const lowerRank = new Map<number, number>();
  meta.lowerOrder.forEach((id, i) => lowerRank.set(id, i));
  const bagRank = new Map<number, number>();
  meta.bags.forEach((id, i) => bagRank.set(id, i));
  const rankOf = (atom: SceneAtom): number => {
    if (isNeutralWishlistCandidate(atom, meta)) {
      if (atom.role === 'bottom') return 19;
      return 20 + meta.upperOrder.length;
    }
    switch (atom.role) {
      case 'outer':
      case 'top':
        return 20 + (upperRank.get(atom.orderIndex) ?? 0);
      case 'one_piece':
        return 26 + meta.onePieces.indexOf(atom.orderIndex);
      case 'bottom': {
        const r = lowerRank.get(atom.orderIndex);
        return r === undefined ? 18 : 18 - r;
      }
      case 'shoes':
        return 40;
      case 'other':
        return 44;
      case 'accessory':
        return 45;
      case 'hat':
        return 47;
      case 'bag':
        return 50 + (bagRank.get(atom.orderIndex) ?? 0);
    }
  };
  const ordered = [...ids].sort((a, b) => {
    const ra = rankOf(atoms[a]!);
    const rb = rankOf(atoms[b]!);
    return ra !== rb ? ra - rb : a - b;
  });
  const out: PlacedItem[] = [];
  ordered.forEach((id, i) => {
    const atom = atoms[id]!;
    const pos = positions.get(id) ?? [0, 0];
    const ax = tx + s * pos[0];
    const ay = ty + s * pos[1];
    const z = i + 1;
    const { placement, geom } = makePlacement(atom, ax, ay, s, placementAngle(atom, meta), z);
    out.push({
      atom,
      placement,
      anchorX: ax,
      anchorY: ay,
      geom,
      z,
      scale: s,
      entityBounds: imageBoxBounds(geom, atom.mask.box),
      contactBounds: atom.isBag ? imageBoxBounds(geom, atom.natural.body) : imageBoxBounds(geom, atom.mask.box),
    });
  });
  return out;
}

function pointInItemEntity(placed: PlacedItem, bx: number, by: number): boolean {
  const b = placed.entityBounds;
  if (bx < b.x0 || bx > b.x1 || by < b.y0 || by > b.y1) return false;
  const [u, v] = boardToImage(placed.geom, bx, by);
  return maskOccupiedAt(placed.atom.mask, u, v);
}

function pointInItemContact(placed: PlacedItem, bx: number, by: number): boolean {
  if (placed.atom.isBag) {
    const b = placed.contactBounds;
    if (bx < b.x0 || bx > b.x1 || by < b.y0 || by > b.y1) return false;
    const [u, v] = boardToImage(placed.geom, bx, by);
    return insideBodyBox(placed.atom, u, v) && maskOccupiedAt(placed.atom.mask, u, v);
  }
  return pointInItemEntity(placed, bx, by);
}

function coarseOverlapPlaced(a: SceneAtom, ax: number, ay: number, b: SceneAtom, bx: number, by: number): number {
  const samplerIsA = a.bodyArea <= b.bodyArea;
  const sampler = samplerIsA ? a : b;
  const other = samplerIsA ? b : a;
  const gS = geometryAt(sampler, samplerIsA ? ax : bx, samplerIsA ? ay : by, 1, 0);
  const gO = geometryAt(other, samplerIsA ? bx : ax, samplerIsA ? by : ay, 1, 0);
  const set = sampler.isBag ? sampler.body : sampler.entity;
  const pts = set.coarse;
  const total = set.coarseTotal;
  if (total === 0) return 0;
  let hits = 0;
  for (let i = 0; i < total; i += 1) {
    const lx = (pts[i * 2]! - 0.5) * gS.dw;
    const ly = (pts[i * 2 + 1]! - 0.5) * gS.dh;
    const px = gS.cx + lx;
    const py = gS.cy + ly;
    const dx = px - gO.cx;
    const dy = py - gO.cy;
    const u = 0.5 + dx * gO.invDw;
    const v = 0.5 + dy * gO.invDh;
    if (other.isBag) {
      if (insideBodyBox(other, u, v)) hits += 1;
    } else if (maskOccupiedAt(other.mask, u, v)) {
      hits += 1;
    }
  }
  return hits / total;
}

export function coarseOverlapRatioAt(
  a: SceneAtom,
  aPos: readonly [number, number],
  b: SceneAtom,
  bPos: readonly [number, number],
): number {
  return coarseOverlapPlaced(a, aPos[0], aPos[1], b, bPos[0], bPos[1]);
}

export function shapeGapAt(
  a: SceneAtom,
  aPos: readonly [number, number],
  b: SceneAtom,
  bPos: readonly [number, number],
): number {
  if (coarseOverlapPlaced(a, aPos[0], aPos[1], b, bPos[0], bPos[1]) > 0) return 0;
  const gA = geometryAt(a, aPos[0], aPos[1], 1, 0);
  const gB = geometryAt(b, bPos[0], bPos[1], 1, 0);
  let best = Infinity;
  for (let i = 0; i < a.boundaryTotal; i += 1) {
    const [ax, ay] = imageToBoard(gA, a.boundary[i * 2]!, a.boundary[i * 2 + 1]!);
    for (let j = 0; j < b.boundaryTotal; j += 1) {
      const [bx, by] = imageToBoard(gB, b.boundary[j * 2]!, b.boundary[j * 2 + 1]!);
      const dx = ax - bx;
      const dy = ay - by;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
  }
  return Number.isFinite(best) ? Math.sqrt(best) : 999;
}

export function coarseOcclusionFraction(
  target: SceneAtom,
  tPos: readonly [number, number],
  occluder: SceneAtom,
  oPos: readonly [number, number],
): number {
  const gT = geometryAt(target, tPos[0], tPos[1], 1, 0);
  const gO = geometryAt(occluder, oPos[0], oPos[1], 1, 0);
  const pts = target.entity.coarse;
  const total = target.entity.coarseTotal;
  if (total === 0) return 0;
  let hits = 0;
  for (let i = 0; i < total; i += 1) {
    const lx = (pts[i * 2]! - 0.5) * gT.dw;
    const ly = (pts[i * 2 + 1]! - 0.5) * gT.dh;
    const px = gT.cx + lx;
    const py = gT.cy + ly;
    const [u, v] = boardToImage(gO, px, py);
    if (maskOccupiedAt(occluder.mask, u, v)) hits += 1;
  }
  return hits / total;
}

export function sweepPlacement(
  prev: SceneAtom,
  prevPos: readonly [number, number],
  next: SceneAtom,
  dir: readonly [number, number],
  targetOverlap: number,
): [number, number] {
  const len = Math.hypot(dir[0], dir[1]) || 1;
  const dx = dir[0] / len;
  const dy = dir[1] / len;
  const halfW1 = prev.fgW / 2;
  const halfH1 = prev.fgH / 2;
  const halfW2 = next.fgW / 2;
  const halfH2 = next.fgH / 2;
  const tx = Math.abs(dx) > 1e-6 ? (halfW1 + halfW2 + 4) / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-6 ? (halfH1 + halfH2 + 4) / Math.abs(dy) : Infinity;
  const tFar = Math.min(tx, ty);
  if (!Number.isFinite(tFar) || tFar <= 0) return [prevPos[0], prevPos[1]];
  const at = (t: number): [number, number] => [prevPos[0] + dx * t, prevPos[1] + dy * t];
  const p0 = at(0);
  if (coarseOverlapPlaced(prev, prevPos[0], prevPos[1], next, p0[0], p0[1]) <= targetOverlap) return p0;
  let lo = 0;
  let hi = tFar;
  for (let iter = 0; iter < 8; iter += 1) {
    const mid = (lo + hi) / 2;
    const pm = at(mid);
    const ov = coarseOverlapPlaced(prev, prevPos[0], prevPos[1], next, pm[0], pm[1]);
    if (ov > targetOverlap) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2);
}

export type EvalStage = 'coarse' | 'fine';

export interface EvalOptions {
  stage: EvalStage;
  scale: number;
  scaleKind: 'ordinary' | 'accessory';
}

export interface VisibilityMetric {
  id: number;
  label: string;
  role: CollageRole;
  visibility: number;
  bodyVisibility: number;
  keyVisibility: number;
  keyConfidence: boolean;
}

export interface LayerEdgeMetric {
  a: number;
  b: number;
  aLabel: string;
  bLabel: string;
  overlap: number;
  contactPx: number;
  valid: boolean;
}

export interface LayerGroupMetric {
  zone: 'upper' | 'lower';
  ids: number[];
  edges: LayerEdgeMetric[];
  connected: boolean;
  maxOverlap: number;
  preferred: boolean;
}

export interface LinkMetric {
  kind: string;
  a: number;
  b: number;
  aLabel: string;
  bLabel: string;
  gapPx: number;
  contactPx: number;
  overlap: number;
  targetPx: number;
  rejectPx: number;
  ok: boolean;
}

export interface ScoreComponents {
  groupGap: number;
  groupOverlap: number;
  keyRegion: number;
  whitespace: number;
  visualWeight: number;
  scale: number;
  stability: number;
  visibilityMargin: number;
  total: number;
}

export interface BoardEvaluation {
  stage: EvalStage;
  failures: string[];
  visibility: VisibilityMetric[];
  upperGroup?: LayerGroupMetric;
  lowerGroup?: LayerGroupMetric;
  links: LinkMetric[];
  occupancy: number;
  balance: BoardBalance;
  mainCount: number;
  active: Record<keyof typeof SCENE_SCORE_WEIGHTS, boolean>;
  centroid: { x: number; y: number };
  score: ScoreComponents;
  pass: boolean;
}

interface VisibilityResult {
  visibility: number;
  keyVisibility: number;
  total: number;
  keyTotal: number;
}

function evalPointVisibility(
  placed: PlacedItem,
  set: PointSet,
  stage: EvalStage,
  fronts: readonly PlacedItem[],
): VisibilityResult {
  const pts = stage === 'fine' ? set.fine : set.coarse;
  const total = stage === 'fine' ? set.fineTotal : set.coarseTotal;
  const flags = stage === 'fine' ? set.keyFine : set.keyCoarse;
  const keyTotal = stage === 'fine' ? set.keyFineTotal : set.keyCoarseTotal;
  if (fronts.length === 0 && total > 0) return { visibility: 1, keyVisibility: 1, total, keyTotal };
  const g = placed.geom;
  let visible = 0;
  let keyVisible = 0;
  for (let i = 0; i < total; i += 1) {
    const lx = (pts[i * 2]! - 0.5) * g.dw;
    const ly = (pts[i * 2 + 1]! - 0.5) * g.dh;
    const bx = g.cx + g.cos * lx - g.sin * ly;
    const by = g.cy + g.sin * lx + g.cos * ly;
    let covered = false;
    for (let f = 0; f < fronts.length; f += 1) {
      if (pointInItemEntity(fronts[f]!, bx, by)) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      visible += 1;
      if (flags[i]) keyVisible += 1;
    }
  }
  const visibility = total > 0 ? visible / total : 0;
  const keyVisibility = keyTotal > 0 ? keyVisible / keyTotal : visibility;
  return { visibility, keyVisibility, total, keyTotal };
}

function overlapRatioPlaced(a: PlacedItem, b: PlacedItem, stage: EvalStage): number {
  const sampler = a.atom.bodyArea <= b.atom.bodyArea ? a : b;
  const other = sampler === a ? b : a;
  const set = sampler.atom.isBag ? sampler.atom.body : sampler.atom.entity;
  const pts = stage === 'fine' ? set.fine : set.coarse;
  const total = stage === 'fine' ? set.fineTotal : set.coarseTotal;
  if (total === 0) return 0;
  const gS = sampler.geom;
  const gO = other.geom;
  let hits = 0;
  for (let i = 0; i < total; i += 1) {
    const lx = (pts[i * 2]! - 0.5) * gS.dw;
    const ly = (pts[i * 2 + 1]! - 0.5) * gS.dh;
    const px = gS.cx + gS.cos * lx - gS.sin * ly;
    const py = gS.cy + gS.sin * lx + gS.cos * ly;
    const dx = px - gO.cx;
    const dy = py - gO.cy;
    const u = 0.5 + (gO.cos * dx + gO.sin * dy) * gO.invDw;
    const v = 0.5 + (-gO.sin * dx + gO.cos * dy) * gO.invDh;
    if (other.atom.isBag) {
      if (insideBodyBox(other.atom, u, v) && maskOccupiedAt(other.atom.mask, u, v)) hits += 1;
    } else if (maskOccupiedAt(other.atom.mask, u, v)) {
      hits += 1;
    }
  }
  return hits / total;
}

function visibleBoundary(
  item: PlacedItem,
  partner: PlacedItem,
  all: readonly PlacedItem[],
): { xs: number[]; ys: number[]; count: number } {
  const blockers: PlacedItem[] = [];
  for (const o of all) {
    if (o !== item && o !== partner && o.z > item.z) blockers.push(o);
  }
  const xs: number[] = [];
  const ys: number[] = [];
  const g = item.geom;
  for (let i = 0; i < item.atom.boundaryTotal; i += 1) {
    const u = item.atom.boundary[i * 2]!;
    const v = item.atom.boundary[i * 2 + 1]!;
    if (partner.atom.role === 'shoes' && (item.atom.role === 'bottom' || item.atom.role === 'one_piece')) {
      const fg = item.atom.natural.foreground;
      if (v < fg.y + .75 * fg.h) continue;
    }
    const lx = (u - 0.5) * g.dw;
    const ly = (v - 0.5) * g.dh;
    const bx = g.cx + g.cos * lx - g.sin * ly;
    const by = g.cy + g.sin * lx + g.cos * ly;
    let covered = false;
    for (const blk of blockers) {
      if (pointInItemEntity(blk, bx, by)) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      xs.push(bx);
      ys.push(by);
    }
  }
  return { xs, ys, count: xs.length };
}

interface PairGapContact {
  gapPx: number;
  contactPx: number;
  overlap: number;
}

function pairGapContact(
  a: PlacedItem,
  b: PlacedItem,
  all: readonly PlacedItem[],
  stage: EvalStage,
  scale: number,
): PairGapContact {
  // A distant AABB can reject a pair cheaply. It cannot establish contact.
  const l = a.contactBounds, r = b.contactBounds;
  const dx = Math.max(l.x0 - r.x1, r.x0 - l.x1, 0);
  const dy = Math.max(l.y0 - r.y1, r.y0 - l.y1, 0);
  if (dx > 24 || dy > 24) return { gapPx: Infinity, contactPx: 0, overlap: 0 };
  const overlap = dx || dy ? 0 : overlapRatioPlaced(a, b, stage);
  const va = visibleBoundary(a, b, all), vb = visibleBoundary(b, a, all);
  if (!va.count || !vb.count) return { gapPx: Infinity, contactPx: 0, overlap };
  const sa = a.atom.boundarySpacing * scale, sb = b.atom.boundarySpacing * scale;
  const perimeter = Math.min(va.count * sa, vb.count * sb);
  const support = perimeter < 4 ? .25 * perimeter : clamp(.06 * perimeter, 4, 12);
  // An exposed crossing of sufficient length yields a shared visible edge:
  // the front contour both ends the rear region and bounds the front one.
  const front = a.z > b.z ? va : vb, back = a.z > b.z ? b : a;
  const ds = a.z > b.z ? sa : sb;
  let seam = 0;
  for (let j = 0; j < front.count; j++) {
    if (pointInItemContact(back, front.xs[j]!, front.ys[j]!)) seam += ds;
  }
  if (seam >= support) return { gapPx: 0, contactPx: seam, overlap };

  // For a gap, require support on both sides. A lone projecting tip
  // contributes one sample, never the minimum over the entire perimeter.
  const da = new Float32Array(va.count).fill(Infinity);
  const db = new Float32Array(vb.count).fill(Infinity);
  for (let i = 0; i < va.count; i++) {
    const x = va.xs[i]!, y = va.ys[i]!;
    let near = Infinity;
    for (let j = 0; j < vb.count; j++) {
      const xj = x - vb.xs[j]!, yj = y - vb.ys[j]!;
      const d = xj * xj + yj * yj;
      if (d < near) near = d;
      if (d < db[j]!) db[j] = d;
    }
    da[i] = near;
  }
  const kth = (distances: Float32Array, step: number) =>
    distances.sort()[Math.min(distances.length, Math.max(1, Math.ceil(support / step))) - 1]!;
  const gapPx = Math.sqrt(Math.max(kth(da, sa), kth(db, sb)));
  return { gapPx, contactPx: support, overlap };
}

function evalLayerGroup(
  zone: 'upper' | 'lower',
  orderIds: readonly number[],
  byId: ReadonlyMap<number, PlacedItem>,
  all: readonly PlacedItem[],
  stage: EvalStage,
  scale: number,
  preferred: readonly [number, number],
  addFailure: (token: string) => void,
): LayerGroupMetric | undefined {
  const items = orderIds.map((id) => byId.get(id)).filter((p): p is PlacedItem => Boolean(p));
  if (items.length < 2) return undefined;
  const parent = items.map((_, i) => i);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) cur = parent[cur]!;
    let node = x;
    while (parent[node] !== node) {
      const next = parent[node]!;
      parent[node] = cur;
      node = next;
    }
    return cur;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const edges: LayerEdgeMetric[] = [];
  let maxOverlap = 0;
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      const res = pairGapContact(a, b, all, stage, scale);
      maxOverlap = Math.max(maxOverlap, res.overlap);
      const edge: LayerEdgeMetric = {
        a: a.atom.orderIndex,
        b: b.atom.orderIndex,
        aLabel: a.atom.label,
        bLabel: b.atom.label,
        overlap: res.overlap,
        contactPx: res.contactPx,
        valid: false,
      };
      if (res.overlap > 0.50 + 1e-9) {
        addFailure(`layer-overlap-excess:${zone}:${a.atom.label}/${b.atom.label}`);
      }
      if (res.contactPx >= CONTACT_MIN_PX && (res.gapPx <= 3.072 ||
          (res.gapPx <= 5.76 && res.overlap >= .03))) {
        edge.valid = true;
        union(i, j);
      }
      edges.push(edge);
    }
  }
  const root = find(0);
  let connected = true;
  for (let i = 1; i < items.length; i += 1) {
    if (find(i) !== root) connected = false;
  }
  if (!connected) addFailure(`layer-disconnected:${zone}`);
  const qualifying = edges.filter((e) => e.valid && e.overlap >= 0.06 - 1e-9);
  if (qualifying.length === 0) addFailure(`layer-overlap-low:${zone}`);
  const preferredOk =
    qualifying.length > 0 &&
    qualifying.every((e) => e.overlap >= preferred[0] - 1e-9 && e.overlap <= preferred[1] + 1e-9);
  return {
    zone,
    ids: items.map((p) => p.atom.orderIndex),
    edges,
    connected,
    maxOverlap,
    preferred: preferredOk,
  };
}

/** Squared band loss, returned as utility so higher remains better. */
function bandUtility(x: number, lo: number, hi: number, span: number): number {
  if (!Number.isFinite(x)) return 0;
  const diff = Math.max(0, lo - x, x - hi) / Math.max(span, 1e-9);
  return 1 - Math.min(1, diff * diff);
}
export function aggregateUtility(values: readonly number[]): number {
  if (!values.length) return 1;
  let sum = 0, worst = 1;
  for (const value of values) { sum += value; worst = Math.min(value, worst); }
  return .5 * (sum / values.length + worst);
}

export function gapScore(gap: number, target: number, reject: number): number {
  return bandUtility(gap, 0, target, reject - target);
}

export function scaleScore(s: number, kind: EvalOptions['scaleKind']): number {
  return kind === 'accessory' && s > 0 ? 1 : bandUtility(s, .88, SCENE_PREFERRED_MAX, .36);
}

// Count the primary clothes, main footwear and bridge. An extra earring
// must not push a four-piece composition into a different density band.
function density(count: number): [number, number, number, number] {
  if (count <= 3) return [.20, .46, .02, .19];
  if (count <= 5) return [.32, .55, .05, .23];
  return [.40, .61, .10, .28];
}
export function occupancyScore(occupancy: number, count: number): number {
  const [lo, hi] = density(count);
  return count < 2 ? 1 : bandUtility(occupancy, lo, hi, .12);
}

function layerUtilities(group: LayerGroupMetric | undefined): number[] {
  if (!group) return [];
  const [lo, hi] = group.zone === 'upper' ? [.12, .26] : [.10, .30];
  return group.ids.map(id => {
    let peak = 0;
    for (const edge of group.edges) {
      if ((edge.a === id || edge.b === id) && edge.valid) peak = Math.max(peak, edge.overlap);
    }
    return bandUtility(peak, lo, hi, .15);
  });
}

function compatibilityUtility(byId: ReadonlyMap<number, PlacedItem>, meta: BoardMeta): number | undefined {
  if (meta.upperOrder.length !== 2 || meta.lowerOrder.length !== 1 || meta.shoes.length !== 1 ||
      meta.onePieces.length || meta.bags.length !== meta.smallBags.length || meta.bags.length > 1 ||
      meta.accOrder.length || byId.size !== 4 + meta.bags.length) return;
  const anchors: Array<[number, number, number]> = [
    [meta.upperOrder[0]!, .27, .485], [meta.upperOrder[1]!, .53, .56],
    [meta.lowerOrder[0]!, .755, .41], [meta.shoes[0]!, .775, .83],
  ];
  if (meta.smallBags.length) anchors.push([meta.smallBags[0]!, .14, .78]);
  const diagonal = Math.hypot(SCENE_BOARD_W, SCENE_BOARD_H);
  return aggregateUtility(anchors.map(([id, nx, ny]) => {
    const member = byId.get(id)!;
    const shift = Math.hypot(member.anchorX - SCENE_BOARD_W * nx, member.anchorY - SCENE_BOARD_H * ny);
    return bandUtility(shift / diagonal, 0, .04, .12);
  }));
}

function placedFgRect(p: PlacedItem): SceneRect {
  return fgRectAt(p.atom, [p.anchorX, p.anchorY], p.scale);
}

function placedBodyRect(p: PlacedItem): SceneRect {
  return bodyRectAt(p.atom, [p.anchorX, p.anchorY], p.scale);
}

function computeStability(
  byId: ReadonlyMap<number, PlacedItem>,
  meta: BoardMeta,
): number {
  const results: boolean[] = [];
  const center = (id: number): [number, number] | undefined => {
    const p = byId.get(id);
    if (!p) return undefined;
    const r = placedFgRect(p);
    return [r.cx, r.cy];
  };
  const firstUpper = meta.upperOrder[0];
  if (firstUpper !== undefined) {
    const c0 = center(firstUpper);
    if (c0) {
      for (let k = 1; k < meta.upperOrder.length; k += 1) {
        const ck = center(meta.upperOrder[k]!);
        if (ck) results.push(ck[0] >= c0[0] - 1 && ck[1] >= c0[1] - 1);
      }
      for (const op of meta.onePieces) {
        const ck = center(op);
        if (ck) results.push(ck[0] >= c0[0] - 1 && ck[1] >= c0[1] - 1);
      }
    }
  }
  for (let k = 1; k < meta.lowerOrder.length; k += 1) {
    const prev = center(meta.lowerOrder[k - 1]!);
    const cur = center(meta.lowerOrder[k]!);
    if (prev && cur) results.push(cur[0] >= prev[0] - 1 && cur[1] <= prev[1] + 1);
  }
  if (firstUpper !== undefined && meta.lowerOrder.length > 0) {
    const cu = center(firstUpper);
    const cl = center(meta.lowerOrder[0]!);
    if (cu && cl) results.push(cl[0] >= cu[0] - 1);
  } else if (meta.onePieces.length > 0 && meta.lowerOrder.length > 0) {
    const cd = center(meta.onePieces[0]!);
    const cl = center(meta.lowerOrder[0]!);
    if (cd && cl) results.push(cl[0] >= cd[0] - 1);
  }
  if (meta.shoes.length > 0) {
    const refOrder = meta.lowerOrder.length > 0 ? meta.lowerOrder : meta.onePieces.length > 0 ? meta.onePieces : meta.uppers;
    let refP: PlacedItem | undefined;
    for (const id of refOrder) {
      const p = byId.get(id);
      if (!p) continue;
      if (!refP || placedFgRect(p).bottom > placedFgRect(refP).bottom) refP = p;
    }
    if (refP) {
      const rc = placedFgRect(refP).cy;
      for (const sid of meta.shoes) {
        const c = center(sid);
        if (c) results.push(c[1] >= rc - 1);
      }
    }
  }
  if (meta.primaryBridge !== null) {
    const bag = byId.get(meta.primaryBridge);
    const refId = firstUpper ?? meta.onePieces[0];
    if (bag && refId !== undefined) {
      const rc = center(refId);
      if (rc) results.push(bag.anchorY >= rc[1] - 1);
    }
  }
  for (const bid of meta.smallBags) {
    const bag = byId.get(bid);
    const hostId = meta.uppers[0] ?? meta.onePieces[0] ?? meta.lowerOrder[0];
    if (!bag || hostId === undefined) continue;
    const host = byId.get(hostId);
    if (!host) continue;
    const hc = placedFgRect(host);
    results.push(bag.anchorX <= hc.cx + 1 && bag.anchorY >= hc.cy - 1);
  }
  const hostless: PlacedItem[] = [];
  for (const id of meta.accOrder) {
    const acc = byId.get(id);
    if (!acc) continue;
    const hostId = meta.hosts[id] ?? null;
    const accRect = placedFgRect(acc);
    if (hostId === null) {
      hostless.push(acc);
      continue;
    }
    const host = byId.get(hostId);
    if (!host) {
      hostless.push(acc);
      continue;
    }
    const hostRect = host.atom.isBag ? placedBodyRect(host) : placedFgRect(host);
    const hostCenter = placedFgRect(host);
    if (acc.atom.role === 'hat' || acc.atom.zone === 'head' || acc.atom.zone === 'ear') {
      results.push(accRect.cx < hostCenter.cx && accRect.cy < hostCenter.cy);
    } else if (acc.atom.zone === 'wrist') {
      results.push(Math.abs(accRect.cx - hostCenter.cx) >= hostCenter.w * .24 && rectGap(accRect, hostRect) <= 16);
    } else {
      results.push(rectGap(accRect, hostRect) <= 16);
    }
  }
  if (hostless.length >= 2) {
    for (let i = 0; i < hostless.length; i += 1) {
      let nearest = Infinity;
      for (let j = 0; j < hostless.length; j += 1) {
        if (i === j) continue;
        const d = rectGap(placedFgRect(hostless[i]!), placedFgRect(hostless[j]!));
        if (d < nearest) nearest = d;
      }
      results.push(nearest <= 48);
    }
  }
  if (results.length === 0) return 1;
  return results.filter(Boolean).length / results.length;
}

function isMainRole(role: CollageRole): boolean {
  return role === 'outer' || role === 'top' || role === 'one_piece' || role === 'bottom' || role === 'shoes';
}

export function evaluateBoardPlaced(
  placedInput: readonly PlacedItem[],
  meta: BoardMeta,
  options: EvalOptions,
): BoardEvaluation {
  const stage = options.stage;
  const scale = options.scale;
  const placed = [...placedInput].sort((a, b) => a.z - b.z);
  const byId = new Map<number, PlacedItem>();
  for (const p of placed) byId.set(p.atom.orderIndex, p);
  const failures: string[] = [];
  const addFailure = (token: string): void => {
    if (!failures.includes(token)) failures.push(token);
  };

  // ---- Visibility + key region gates ----
  const visibility: VisibilityMetric[] = [];
  for (const p of placed) {
    const bounds = p.entityBounds;
    const fronts = placed.filter(q => q.z > p.z && q.entityBounds.x0 <= bounds.x1 &&
      q.entityBounds.x1 >= bounds.x0 && q.entityBounds.y0 <= bounds.y1 && q.entityBounds.y1 >= bounds.y0);
    const entityRes = evalPointVisibility(p, p.atom.entity, stage, fronts);
    const bodyRes = p.atom.isBag ? evalPointVisibility(p, p.atom.body, stage, fronts) : entityRes;
    const keyVisibility = p.atom.isBag ? bodyRes.keyVisibility : entityRes.keyVisibility;
    const metric: VisibilityMetric = {
      id: p.atom.orderIndex,
      label: p.atom.label,
      role: p.atom.role,
      visibility: entityRes.visibility,
      bodyVisibility: bodyRes.visibility,
      keyVisibility,
      keyConfidence: p.atom.keyConfidence,
    };
    visibility.push(metric);
    const label = p.atom.label;
    if (isMainRole(p.atom.role)) {
      if (entityRes.visibility < SCENE_VISIBILITY_TARGETS.mainGate - 1e-9) {
        addFailure(`visibility:${label}:${p.atom.role}`);
      }
      if (p.atom.keyConfidence && keyVisibility < SCENE_VISIBILITY_TARGETS.keyGate - 1e-9) {
        addFailure(`key-visibility:${label}`);
      }
    } else if (p.atom.role === 'bag') {
      if (entityRes.visibility < SCENE_VISIBILITY_TARGETS.bagGate - 1e-9) {
        addFailure(`bag-visibility:${label}`);
      }
      if (bodyRes.visibility < SCENE_VISIBILITY_TARGETS.bagGate - 1e-9) {
        addFailure(`bag-body-visibility:${label}`);
      }
      if (p.atom.keyConfidence && keyVisibility < SCENE_VISIBILITY_TARGETS.keyGate - 1e-9) {
        addFailure(`key-visibility:${label}`);
      }
    } else if (entityRes.visibility < SCENE_VISIBILITY_TARGETS.accessoryGate - 1e-9) {
      addFailure(`accessory-visibility:${label}`);
    }
  }

  // ---- Layer groups ----
  const upperGroup = evalLayerGroup('upper', meta.upperCluster, byId, placed, stage, scale, [0.12, 0.26], addFailure);
  const lowerGroup = evalLayerGroup('lower', meta.lowerOrder, byId, placed, stage, scale, [0.10, 0.30], addFailure);

  // ---- Structural links ----
  const links: LinkMetric[] = [];
  interface PairChoice {
    a: PlacedItem;
    b: PlacedItem;
    gapPx: number;
    contactPx: number;
    overlap: number;
  }
  const betterPair = (cand: PairChoice, best: PairChoice): boolean => {
    if (cand.gapPx !== best.gapPx) return cand.gapPx < best.gapPx;
    if (cand.contactPx !== best.contactPx) return cand.contactPx > best.contactPx;
    if (cand.a.atom.orderIndex !== best.a.atom.orderIndex) return cand.a.atom.orderIndex < best.a.atom.orderIndex;
    return cand.b.atom.orderIndex < best.b.atom.orderIndex;
  };
  const runLink = (
    kind: string,
    groupAIds: readonly number[],
    groupBIds: readonly number[],
    targetPx: number,
    rejectPx: number,
    minContactPx: number,
  ): LinkMetric | null => {
    const groupA = groupAIds.map((id) => byId.get(id)).filter((p): p is PlacedItem => Boolean(p));
    const groupB = groupBIds.map((id) => byId.get(id)).filter((p): p is PlacedItem => Boolean(p));
    if (groupA.length === 0 || groupB.length === 0) return null;
    let bestValid: PairChoice | null = null;
    let bestAny: PairChoice | null = null;
    for (const a of groupA) {
      for (const b of groupB) {
        const res = pairGapContact(a, b, placed, stage, scale);
        const cand: PairChoice = { a, b, gapPx: res.gapPx, contactPx: res.contactPx, overlap: res.overlap };
        if (!bestAny || betterPair(cand, bestAny)) bestAny = cand;
        if (res.contactPx >= minContactPx - 1e-6 && (!bestValid || betterPair(cand, bestValid))) bestValid = cand;
      }
    }
    const chosen = bestValid ?? bestAny!;
    const gapOk = Number.isFinite(chosen.gapPx) && chosen.gapPx <= rejectPx + 1e-6;
    const contactOk = chosen.contactPx >= minContactPx - 1e-6;
    const metric: LinkMetric = {
      kind,
      a: chosen.a.atom.orderIndex,
      b: chosen.b.atom.orderIndex,
      aLabel: chosen.a.atom.label,
      bLabel: chosen.b.atom.label,
      gapPx: chosen.gapPx,
      overlap: chosen.overlap,
      contactPx: chosen.contactPx,
      targetPx,
      rejectPx,
      ok: gapOk && contactOk,
    };
    links.push(metric);
    return metric;
  };
  const enforceLink = (metric: LinkMetric | null, minContactPx: number): void => {
    if (!metric) return;
    if (!Number.isFinite(metric.gapPx) || metric.gapPx > metric.rejectPx + 1e-6) {
      addFailure(`link-gap:${metric.kind}:${metric.aLabel}/${metric.bLabel}`);
    }
    if (minContactPx > 0 && metric.contactPx < minContactPx - 1e-6) {
      addFailure(`link-contact:${metric.kind}:${metric.aLabel}/${metric.bLabel}`);
    }
  };

  const upperSide = meta.upperCluster;
  const lowerSide = meta.lowerOrder;
  // Simulated neighbours are not declared layers. Validate their real
  // contact and cap the compression separately from owned-to-owned edges.
  for (const p of placed) {
    if (!isNeutralWishlistCandidate(p.atom, meta)) continue;
    const peers = p.atom.role === 'bottom' ? lowerSide : upperSide;
    const edge = runLink('preview-edge', [p.atom.orderIndex], peers, 3.072, 5.76, CONTACT_MIN_PX);
    enforceLink(edge, CONTACT_MIN_PX);
    if (stage === 'fine' && peers.some(id => {
      const q = byId.get(id);
      return q && overlapRatioPlaced(p, q, stage) > .12 + 1e-9;
    })) addFailure('preview-overlap-excess');
  }
  const bridgeId = meta.primaryBridge;
  let bridgeValid = false;
  if (bridgeId !== null && meta.hasGarments && byId.has(bridgeId)) {
    let hadSide = false;
    let allOk = true;
    if (upperSide.length > 0) {
      const m = runLink('bag-bridge-upper', [bridgeId], upperSide, GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
      if (m) {
        hadSide = true;
        enforceLink(m, CONTACT_MIN_PX);
        if (!m.ok) allOk = false;
      }
    }
    if (lowerSide.length > 0) {
      const m = runLink('bag-bridge-lower', [bridgeId], lowerSide, GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
      if (m) {
        hadSide = true;
        enforceLink(m, CONTACT_MIN_PX);
        if (!m.ok) allOk = false;
      }
    }
    bridgeValid = hadSide && allOk;
  }
  if (upperSide.length > 0 && lowerSide.length > 0 && !(bridgeId !== null && bridgeValid)) {
    const m = runLink('upper-lower', upperSide, lowerSide, GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
    enforceLink(m, CONTACT_MIN_PX);
  }
  if (meta.shoes.length > 0) {
    const ref = meta.lowerOrder.length > 0 ? meta.lowerOrder : meta.onePieces.length > 0 ? meta.onePieces : meta.uppers;
    if (ref.length > 0) {
      for (const sid of meta.shoes) {
        const m = runLink('shoes-hem', [sid], ref, GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
        enforceLink(m, CONTACT_MIN_PX);
      }
    }
  }
  if (meta.hasGarments) {
    const mainGroup = [...new Set([...meta.upperCluster, ...meta.lowerOrder])];
    if (mainGroup.length > 0) {
      for (const bid of meta.bags) {
        if (bid === bridgeId) continue;
        if (meta.smallBags.includes(bid)) {
          const host = meta.uppers[0] ?? meta.onePieces[0] ?? meta.uppers[meta.uppers.length - 1] ?? meta.lowerOrder[0];
          if (host !== undefined) {
            const m = runLink('bag-hem', [bid], [host], GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
            enforceLink(m, CONTACT_MIN_PX);
          }
        } else {
          const m = runLink('bag-side', [bid], mainGroup, GAP_TARGET_PX, GAP_REJECT_PX, CONTACT_MIN_PX);
          enforceLink(m, CONTACT_MIN_PX);
        }
      }
    }
  }

  // ---- Safe-zone check for every entity box at final transform ----
  for (const p of placed) {
    const boxes: ImageForegroundBox[] = [p.atom.natural.foreground, p.atom.natural.body];

    let ok = true;
    for (const box of boxes) {
      const corners: Array<[number, number]> = [
        [box.x, box.y],
        [box.x + box.w, box.y],
        [box.x + box.w, box.y + box.h],
        [box.x, box.y + box.h],
      ];
      for (const [u, v] of corners) {
        const [bx, by] = imageToBoard(p.geom, u, v);
        if (!inSafeZone(bx, by)) ok = false;
      }
    }
    if (!ok) addFailure(`out-of-safe-zone:${p.atom.label}`);
  }

  // Measure the silhouette union, including the part of each layer which
  // survives in front of the others. Extents only prune sampling work.
  const mainCount = meta.upperCluster.length + meta.lowerOrder.length +
    Number(meta.shoes.length > 0) + Number(meta.primaryBridge !== null);
  const balance = measureBoardBalance(placed.map(p => ({
    id: p.atom.orderIndex,
    group: p.atom.role === 'outer' ? 'top' : p.atom.role,
    ...p.entityBounds, contains: (x: number, y: number) => pointInItemEntity(p, x, y),
  })), stage === 'fine');
  const occupancy = balance.occupancy;
  const centroid = {x: balance.cx, y: balance.cy};
  const hasBalance = balance.sampled;
  const gapSub = aggregateUtility(links.map(l => gapScore(l.gapPx, l.targetPx, l.rejectPx)));
  const overlapUtilities = [...layerUtilities(upperGroup), ...layerUtilities(lowerGroup)];
  for (const edge of links) {
    if (edge.kind === 'upper-lower' || edge.kind === 'shoes-hem') {
      overlapUtilities.push(bandUtility(edge.overlap, 0, edge.kind === 'upper-lower' ? .12 : .15, .15));
    }
  }
  const groupOverlapSub = aggregateUtility(overlapUtilities);
  const keys: number[] = [], margins: number[] = [];
  for (const m of visibility) {
    const atom = byId.get(m.id)!.atom;
    const main = isMainRole(m.role), bag = m.role === 'bag';
    if (main || bag) {
      const strength = m.keyConfidence ? 1 : .25;
      keys.push(1 - strength * (1 - bandUtility(m.keyVisibility, atom.keyTarget, 1, .25)));
    }
    const target = bag ? SCENE_VISIBILITY_TARGETS.bagTarget
      : main ? SCENE_VISIBILITY_TARGETS.mainTarget : SCENE_VISIBILITY_TARGETS.accessoryTarget;
    margins.push(bandUtility(bag ? Math.min(m.visibility, m.bodyVisibility) : m.visibility, target, 1, main || bag ? .05 : .25));
  }
  const [, , overlapLo, overlapHi] = density(mainCount);
  const score: ScoreComponents = {
    groupGap: gapSub,
    groupOverlap: groupOverlapSub,
    keyRegion: aggregateUtility(keys),
    whitespace: aggregateUtility([
      occupancyScore(occupancy, mainCount),
      bandUtility(balance.overlap, overlapLo, overlapHi, .10),
      bandUtility(Math.max(balance.bandX, balance.bandY), 0, .06, .06),
    ]),
    visualWeight: aggregateUtility([
      bandUtility(centroid.x, .43, .57, .12), bandUtility(centroid.y, .41, .59, .12),
      bandUtility(balance.leftShare, .35, .65, .12), bandUtility(balance.groupDrift, 0, .12, .12),
    ]),
    scale: scaleScore(scale, options.scaleKind),
    stability: compatibilityUtility(byId, meta) ?? computeStability(byId, meta),
    visibilityMargin: aggregateUtility(margins),
    total: 0,
  };
  const active: Record<keyof typeof SCENE_SCORE_WEIGHTS, boolean> = {
    groupGap: links.length > 0, groupOverlap: overlapUtilities.length > 0,
    keyRegion: keys.length > 0, whitespace: hasBalance && mainCount >= 2,
    visualWeight: hasBalance, scale: options.scaleKind === 'ordinary',
    stability: placed.length > 1, visibilityMargin: margins.length > 0,
  };
  let weights = 0;
  for (const term of Object.keys(SCENE_SCORE_WEIGHTS) as Array<keyof typeof SCENE_SCORE_WEIGHTS>) {
    if (!active[term]) continue;
    weights += SCENE_SCORE_WEIGHTS[term];
    score.total += SCENE_SCORE_WEIGHTS[term] * score[term];
  }
  score.total = weights ? Math.round(1e6 * score.total / weights) / 1e4 : 0;
  return {
    stage,
    failures,
    visibility,
    upperGroup,
    lowerGroup,
    links,
    balance,
    mainCount,
    active,
    occupancy,
    centroid,
    score,
    pass: failures.length === 0,
  };
}
