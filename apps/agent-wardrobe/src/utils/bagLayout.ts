import type { ImageForegroundBox } from '../contract';
import { usableGarmentMeasurements } from './measurements';

/** Reference board used by the collage design (16:10, 384x240 px). */
export const BAG_BOARD_WIDTH_PX = 384;
export const BAG_BOARD_HEIGHT_PX = 240;

/**
 * Credible same-board px/cm reference for bag flat-lay rendering. It is the
 * median of the approved target ranges / typical finished bag dimensions
 * (e.g. commuter backpack 96px/42cm, 20–24L outdoor 114px/49cm, tote
 * 90px/39cm, duffel 130px/56cm). Used only for render geometry; never written
 * back into business data or measurements.
 */
export const BAG_PX_PER_CM = 2.3;

/** Approved visible-size target ranges in board pixels (384x240 reference). */
export const BAG_TARGET_RANGES = {
  smallClutchWidth: [50, 69],
  smallCrossbodyWidth: [54, 77],
  commuterBackpackHeight: [86, 106],
  wideCommuterBackpackHeight: [103, 118],
  outdoor20to24LHeight: [110, 118],
  outdoor25to30LHeight: [118, 134],
  horizontalTravelWidth: [115, 146],
  verticalTravelHeight: [118, 144],
  regularToteWidth: [76.8, 103.68],
} as const;

export type BagFamily =
  | 'clutch'
  | 'handbag'
  | 'crossbody'
  | 'tote'
  | 'backpack'
  | 'outdoor_backpack'
  | 'travel_duffel'
  | 'suitcase'
  | 'shoulder'
  | 'briefcase'
  | 'waist'
  | 'unknown';

export type BagSizeClass = 'small' | 'medium' | 'large';
export type BagLayoutMode = 'accessory' | 'adaptive' | 'dedicated';
export type BagPrimaryAxis = 'width' | 'height';
export type BagOrientation = 'horizontal' | 'square' | 'vertical';
export type BagSizeEvidenceSource = 'measurements' | 'capacity' | 'visual' | 'category';

export interface BagLayoutItem {
  id?: string;
  category?: string;
  subcategory?: string;
  name?: string;
  notes?: string;
  measurements?: unknown;
  foregroundBox?: ImageForegroundBox;
  bodyBox?: ImageForegroundBox;
  imageWidth?: number;
  imageHeight?: number;
}

export interface ResolvedBagLayout {
  family: BagFamily;
  sizeClass: BagSizeClass;
  layoutMode: BagLayoutMode;
  orientation: BagOrientation;
  primaryAxis: BagPrimaryAxis;
  /** Visible body primary dimension target in board pixels. */
  targetWidthPx: number;
  targetHeightPx: number;
  /** Same targets expressed as percentage of the 384x240 board. */
  targetWidthPct: number;
  targetHeightPct: number;
  /** Pixel aspect ratio (width / height) used to derive the secondary axis. */
  shapeAspect: number;
  /** Body box used as the scaling main axis (falls back to fg/full). */
  renderBox: ImageForegroundBox;
  /** Normalized dense body box came from alpha analysis (not just fg bbox). */
  hasBodyBox: boolean;
  /** Whether real geometry/size evidence exists (vs. bare category fallback). */
  hasEvidence: boolean;
  evidenceSource: BagSizeEvidenceSource;
  capacityLiters?: number;
  sizeCm?: { width?: number; height?: number; depth?: number; strapLength?: number };
  longStrap: boolean;
  /** Legacy fallback frame in board percentage (used when no evidence and the
   * old simple composition must remain unchanged). */
  legacyFrameWidthPct: number;
  legacyFrameHeightPct: number;
  /** Human-readable explanation of thresholds / inputs for tests and UI. */
  rationale: string;
}

const FAMILY_NOMINAL_ASPECT: Record<BagFamily, number> = {
  clutch: 1.45,
  handbag: 1.25,
  crossbody: 1.15,
  tote: 0.875,
  backpack: 0.68,
  outdoor_backpack: 0.62,
  travel_duffel: 1.65,
  suitcase: 0.72,
  shoulder: 1.05,
  briefcase: 1.3,
  waist: 1.6,
  unknown: 1.0,
};

const TRAVEL_FAMILIES = new Set<BagFamily>(['travel_duffel', 'suitcase']);
const HEIGHT_PRIMARY_FAMILIES = new Set<BagFamily>([
  'backpack',
  'outdoor_backpack',
  'suitcase',
]);

const MINI_CUE = /迷你|mini(?:ature)?|小号|小巧|\bmicro\b|小双肩|小背包/i;
const LARGE_CUE = /超大|大号|oversize[dt]?|\blarge\b|大托特|大容量|旅行/i;
const WIDE_CUE = /宽版|\bwide\b/i;
const OUTDOOR_CUE = /登山|徒步|户外|hiking|trekking|outdoor|\btrail\b|山野/i;
const COMMUTE_CUE = /通勤|commut(?:e|er)|daypack|日用/i;
const LONG_STRAP_CUE = /长带|长肩带|斜挎|crossbody|long\s*strap/i;
const NAME_EVIDENCE_CUE = /托特|\btote\b|双肩|背包|backpack|daypack|斜挎|crossbody|单肩|shoulder|手拿|clutch|手袋|手提包|旅行包|驮包|duffel|行李箱|suitcase|公文|briefcase|腰包|胸包/i;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function usableBox(box?: ImageForegroundBox): ImageForegroundBox | undefined {
  if (!box) return undefined;
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return undefined;
  if (box.x < 0 || box.y < 0 || box.x > 1 || box.y > 1 || box.w <= 0 || box.w > 1 || box.h <= 0 || box.h > 1) return undefined;
  if (box.x + box.w > 1.0001 || box.y + box.h > 1.0001) return undefined;
  if (box.fillRatio !== undefined && (!Number.isFinite(box.fillRatio) || box.fillRatio <= 0 || box.fillRatio > 1)) return undefined;
  return box;
}

export function parseExplicitCapacityLiters(item: Pick<BagLayoutItem, 'name' | 'notes' | 'measurements'>): number | undefined {
  const sourceNotes = usableGarmentMeasurements(item.measurements)?.source.notes;
  const texts = [item.name, item.notes, sourceNotes].filter((v): v is string => typeof v === 'string' && v.length > 0);
  const values = new Set<number>();
  for (const text of texts) {
    const re = /(^|[^0-9A-Za-z])(\d{1,3}(?:\.\d{1,2})?)\s*(?:l|升)(?![A-Za-z0-9])/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const numStart = match.index + match[1]!.length;
      const before = text.slice(Math.max(0, numStart - 16), numStart);
      const after = text.slice(re.lastIndex, Math.min(text.length, re.lastIndex + 16));
      // Model numbers / size labels are never capacity.
      if (/(?:型号|款号|货号|尺码|码数|\bsize\b|\bmodel\b|\bno\.?|#)\s*[:：#]?\s*[A-Za-z-]{0,4}\s*$/i.test(before)) continue;
      // Ranges, alternatives and sums (20–30 L, 22/26 L, 20+5 L, 20L/30L) are ambiguous.
      if (/\d(?:\.\d+)?\s*(?:[-–—~～/／+＋、,，]|至|到|和|或|与|\bto\b|\band\b|\bor\b)\s*$/i.test(before)) continue;
      if (/\d(?:\.\d+)?\s*(?:l|升)?\s*(?:[-–—~～/／+＋]|至|到|\bto\b)\s*$/i.test(before)) continue;
      if (/^\s*(?:[-–—~～/／+＋]|至|到|\bto\b)\s*\d/i.test(after)) continue;
      if (/(?:^|[^0-9])[-−]\s*$/i.test(before)) continue;
      // Hydration bladders, liners and rain covers are not the bag's own net capacity.
      const clauseBefore = text.slice(0, numStart);
      const clauseStart = Math.max(-1, ...['，', ',', '。', '；', ';', '、', '\n'].map((ch) => clauseBefore.lastIndexOf(ch))) + 1;
      const beforeClause = clauseBefore.slice(clauseStart);
      const tail = text.slice(re.lastIndex);
      const clauseEnd = /[，,。；;、\n（(]/.exec(tail);
      const afterClause = clauseEnd ? tail.slice(0, clauseEnd.index) : tail.slice(0, 16);
      const accessoryScope = /水袋|水囊|内胆|hydration|bladder|reservoir|防雨罩|rain\s*cover/i;
      const nearAccessory = accessoryScope.test(afterClause)
        || /(?:水袋|水囊|内胆|hydration|bladder|reservoir|防雨罩|rain\s*cover)[^，,。；;、\n]{0,10}$/i.test(beforeClause.slice(-24));
      const explicitNet = /(?:容量|容积|净容量)\s*(?:[:：为约])?\s*$/i.test(beforeClause)
        && !/(?:水袋|水囊|内胆|hydration|bladder|reservoir|防雨罩|rain\s*cover)[^，,。；;、\n]{0,4}(?:容量|容积)\s*$/i.test(beforeClause);
      if (nearAccessory && !explicitNet) continue;
      const value = Number(match[2]);
      if (!Number.isFinite(value)) continue;
      if (value < 1 || value > 120) return undefined;
      values.add(Math.round(value * 100) / 100);
    }
  }
  return values.size === 1 ? [...values][0] : undefined;
}

export function familyForItem(item: BagLayoutItem): BagFamily {
  const sub = (item.subcategory ?? '').toLowerCase();
  const name = item.name ?? '';
  if (sub === 'hiking_backpack') return 'outdoor_backpack';
  if (sub === 'backpack' || sub === 'daypack') {
    if (OUTDOOR_CUE.test(name) || WIDE_CUE.test(name)) return 'outdoor_backpack';
    return 'backpack';
  }
  if (sub === 'travel' || sub === 'luggage' || sub === 'suitcase') return 'suitcase';
  if (sub === 'duffel_bag' || sub === 'casual_sport_bag') {
    if (/驮包|旅行包|duffel|barrel|行李袋/i.test(name)) return 'travel_duffel';
    if (sub === 'duffel_bag') return 'travel_duffel';
    return 'travel_duffel';
  }
  if (sub === 'tote_bag') return 'tote';
  if (sub === 'crossbody_bag') return 'crossbody';
  if (sub === 'shoulder_bag') return 'shoulder';
  if (sub === 'waist_chest_bag') return 'waist';
  if (sub === 'briefcase') return 'briefcase';
  if (sub === 'clutch') return 'clutch';
  if (sub === 'fashion_bag' || sub === 'canvas_bag' || sub === 'other_bags' || sub === '') {
    // Weak/generic bag subtypes defer to explicit name cues first so e.g.
    // "酒红丝绒托特包" classified as fashion_bag uses tote geometry.
    if (/托特|tote|帆布.*(?:包|袋)|购物袋/i.test(name)) return 'tote';
    if (/斜挎|crossbody|邮差/i.test(name)) return 'crossbody';
    if (/单肩|shoulder|hobo/i.test(name)) return 'shoulder';
    if (/双肩|背包|backpack|daypack/i.test(name)) {
      return OUTDOOR_CUE.test(name) || /登山包/i.test(name) ? 'outdoor_backpack' : 'backpack';
    }
    if (/驮包|旅行包|duffel|行李袋/i.test(name)) return 'travel_duffel';
    if (/行李箱|拉杆箱|登机箱|suitcase|luggage/i.test(name)) return 'suitcase';
    if (/手拿|clutch|手抓/i.test(name)) return 'clutch';
    if (/腰包|胸包|waist|belt bag|chest bag/i.test(name)) return 'waist';
    if (/公文|briefcase|laptop bag/i.test(name)) return 'briefcase';
    if (sub === '' && !name.trim()) return 'unknown';
    return 'handbag';
  }
  if (/托特|tote/i.test(name)) return 'tote';
  if (/双肩|背包|backpack|daypack/i.test(name)) return OUTDOOR_CUE.test(name) ? 'outdoor_backpack' : 'backpack';
  if (/斜挎|crossbody/i.test(name)) return 'crossbody';
  if (/手拿|clutch/i.test(name)) return 'clutch';
  return 'unknown';
}

/**
 * Dense alpha-body estimation input: row/column occupancy arrays (0..1) from
 * the actual transparent main image. A contiguous high-density run around the
 * image center approximates the bag body and excludes sparse handles/long
 * straps; when confidence is low callers fall back to the full foreground box.
 */
export interface AlphaOccupancy {
  rows: readonly number[];
  columns: readonly number[];
}

/**
 * Fit a bag body box from alpha row/column occupancy. Returns undefined when
 * the dense run is too small/ambiguous, so callers keep the full silhouette.
 */
export function fitBagBodyBoxFromOccupancy(
  occupancy: AlphaOccupancy,
  foregroundBox: ImageForegroundBox,
  options: { denseThreshold?: number; minRunFraction?: number } = {},
): ImageForegroundBox | undefined {
  const fg = usableBox(foregroundBox);
  if (!fg) return undefined;
  const threshold = options.denseThreshold ?? 0.22;
  const minRunFraction = options.minRunFraction ?? 0.34;
  const { rows, columns } = occupancy;
  if (rows.length < 4 || columns.length < 4) return undefined;
  const runAroundCenter = (values: readonly number[], start: number, end: number): [number, number] | null => {
    const from = Math.max(0, Math.floor(start * values.length));
    const to = Math.min(values.length - 1, Math.ceil(end * values.length) - 1);
    if (to < from) return null;
    let center = Math.round((from + to) / 2);
    let peak = -1;
    for (let i = from; i <= to; i += 1) {
      if ((values[i] ?? 0) > peak) { peak = values[i] ?? 0; center = i; }
    }
    if (!(peak >= threshold)) return null;
    let lo = center;
    let hi = center;
    const isDense = (v: number) => v >= Math.max(threshold * 0.45, peak * 0.45);
    while (lo > from && isDense(values[lo - 1] ?? 0)) lo -= 1;
    while (hi < to && isDense(values[hi + 1] ?? 0)) hi += 1;
    return [lo, hi];
  };
  const rowRun = runAroundCenter(rows, fg.y, fg.y + fg.h);
  const colRun = runAroundCenter(columns, fg.x, fg.x + fg.w);
  if (!rowRun || !colRun) return undefined;
  const rowSpan = (rowRun[1] - rowRun[0] + 1) / rows.length;
  const colSpan = (colRun[1] - colRun[0] + 1) / columns.length;
  if (rowSpan < minRunFraction * fg.h || colSpan < minRunFraction * fg.w) return undefined;
  if (rowSpan > fg.h * 1.05 || colSpan > fg.w * 1.05) return undefined;
  const x = colRun[0] / columns.length;
  const y = rowRun[0] / rows.length;
  const w = (colRun[1] - colRun[0] + 1) / columns.length;
  const h = (rowRun[1] - rowRun[0] + 1) / rows.length;
  if (!(w > 0) || !(h > 0)) return undefined;
  // Reject degenerate runs that are thinly detached from the fg body.
  if (w < fg.w * 0.2 || h < fg.h * 0.2) return undefined;
  return { x: Math.max(fg.x, x), y: Math.max(fg.y, y), w: Math.min(fg.w, w), h: Math.min(fg.h, h) };
}

/** Pure alpha-array helper compatible with canvas ImageData / sharp raw. */
export function estimateBagBodyBoxFromAlpha(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  threshold = 8,
): ImageForegroundBox | undefined {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 4 || height < 4) return undefined;
  if (rgba.length !== width * height * 4) return undefined;
  const rows = new Array<number>(height).fill(0);
  const columns = new Array<number>(width).fill(0);
  let minX = width, maxX = -1, minY = height, maxY = -1, opaque = 0;
  for (let y = 0; y < height; y += 1) {
    let rowCount = 0;
    for (let x = 0; x < width; x += 1) {
      const a = rgba[(y * width + x) * 4 + 3] ?? 0;
      if (a > threshold) {
        rowCount += 1;
        columns[x] = (columns[x] ?? 0) + 1;
        opaque += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    rows[y] = rowCount / width;
  }
  if (opaque === 0 || maxX < minX || maxY < minY) return undefined;
  if (minX === 0 && minY === 0 && maxX === width - 1 && maxY === height - 1 && opaque / (width * height) >= 0.995) {
    // Full opaque image: fallback body is full frame.
    return { x: 0, y: 0, w: 1, h: 1, fillRatio: 1 };
  }
  const fg: ImageForegroundBox = {
    x: minX / width,
    y: minY / height,
    w: (maxX - minX + 1) / width,
    h: (maxY - minY + 1) / height,
    fillRatio: Math.round((opaque / (width * height)) * 10000) / 10000,
  };
  for (let i = 0; i < width; i += 1) columns[i] = (columns[i] ?? 0) / height;
  return fitBagBodyBoxFromOccupancy({ rows, columns }, fg) ?? fg;
}

function defaultLegacyFrame(family: BagFamily, sizeClass: BagSizeClass): { w: number; h: number } {
  if (family === 'clutch') return { w: 19, h: 22 };
  if (family === 'backpack' || family === 'outdoor_backpack' || family === 'travel_duffel' || family === 'suitcase') {
    return { w: 25, h: 38 };
  }
  if (family === 'unknown') return { w: 24, h: 30 };
  if (sizeClass === 'large') return { w: 25, h: 38 };
  return { w: 22, h: 28 };
}

function rangeMid(range: readonly [number, number]): number {
  return (range[0] + range[1]) / 2;
}

/**
 * Single source of truth for bag size policy and layout strategy. All collage
 * paths (golden, layered/adaptive, dress, dedicated big-bag, multi-bag and
 * legacy fallbacks) call this resolver; no other function keeps its own bag
 * category lists or 10%-only enlargement.
 */
export function resolveBagLayout(item: BagLayoutItem): ResolvedBagLayout {
  const family = familyForItem(item);
  const name = item.name ?? '';
  const measured = usableGarmentMeasurements(item.measurements);
  const dims = measured?.dimensionsCm ?? {};
  const bagW = dims.bagWidth;
  const bagH = dims.bagHeight;
  const bagD = dims.bagDepth;
  const strap = dims.strapLength;
  const hasMeasuredSize = bagW !== undefined || bagH !== undefined;
  const capacity = parseExplicitCapacityLiters(item);
  const fg = usableBox(item.foregroundBox);
  const bodyBoxInput = usableBox(item.bodyBox);
  const renderBox = bodyBoxInput ?? fg ?? { x: 0, y: 0, w: 1, h: 1 };
  const imgW = typeof item.imageWidth === 'number' && Number.isFinite(item.imageWidth) && item.imageWidth > 0 ? item.imageWidth : undefined;
  const imgH = typeof item.imageHeight === 'number' && Number.isFinite(item.imageHeight) && item.imageHeight > 0 ? item.imageHeight : undefined;
  const hasDims = imgW !== undefined && imgH !== undefined;
  const hasVisual = Boolean(fg || hasDims || bodyBoxInput);
  const hasCapacity = capacity !== undefined;
  const nameSizeCue = MINI_CUE.test(name) || LARGE_CUE.test(name) || WIDE_CUE.test(name)
    || COMMUTE_CUE.test(name) || LONG_STRAP_CUE.test(name) || NAME_EVIDENCE_CUE.test(name);
  const evidenceSource: BagSizeEvidenceSource = hasMeasuredSize
    ? 'measurements'
    : hasCapacity
      ? 'capacity'
      : hasVisual || nameSizeCue
        ? 'visual'
        : 'category';
  const hasEvidence = evidenceSource !== 'category';

  const pixelSubjectAspect = fg && hasDims ? (imgW! * fg.w) / (imgH! * fg.h) : undefined;
  const pixelBodyAspect = bodyBoxInput && hasDims ? (imgW! * bodyBoxInput.w) / (imgH! * bodyBoxInput.h) : undefined;
  const measuredAspect = bagW !== undefined && bagH !== undefined && bagH > 0 ? bagW / bagH : undefined;
  const shapeAspect = pixelBodyAspect ?? measuredAspect ?? pixelSubjectAspect ?? (hasDims ? imgW! / imgH! : undefined) ?? FAMILY_NOMINAL_ASPECT[family];

  const travelTreelike = TRAVEL_FAMILIES.has(family);
  const horizontalThreshold = travelTreelike ? 1.15 : 1.25;
  const orientation: BagOrientation = shapeAspect > horizontalThreshold
    ? 'horizontal'
    : shapeAspect < 0.9
      ? 'vertical'
      : 'square';

  const isMiniCue = MINI_CUE.test(name);
  const isLargeCue = LARGE_CUE.test(name);
  const isWideCue = WIDE_CUE.test(name);
  const isCommute = COMMUTE_CUE.test(name);
  const longStrap = (strap !== undefined && strap >= 90) || LONG_STRAP_CUE.test(name) || /斜挎|单肩/.test(name);

  let primaryAxis: BagPrimaryAxis;
  if (family === 'travel_duffel') {
    primaryAxis = orientation === 'horizontal' ? 'width' : 'height';
  } else if (family === 'suitcase') {
    primaryAxis = orientation === 'horizontal' && shapeAspect > 1.35 ? 'width' : 'height';
  } else if (HEIGHT_PRIMARY_FAMILIES.has(family)) {
    primaryAxis = 'height';
  } else if (family === 'unknown') {
    primaryAxis = orientation === 'vertical' ? 'height' : 'width';
  } else {
    primaryAxis = 'width';
  }

  let targetWidthPx = 0;
  let targetHeightPx = 0;
  let primaryPx = 0;
  const rationale: string[] = [];

  const setByWidth = (px: number) => {
    targetWidthPx = px;
    targetHeightPx = px / Math.max(0.1, shapeAspect);
    primaryPx = px;
  };
  const setByHeight = (px: number) => {
    targetHeightPx = px;
    targetWidthPx = px * shapeAspect;
    primaryPx = px;
  };
  const measuredWidth = bagW !== undefined ? bagW * BAG_PX_PER_CM : undefined;
  const measuredHeight = bagH !== undefined ? bagH * BAG_PX_PER_CM : undefined;
  const measuredOtherWidth = bagH !== undefined && bagW === undefined ? measuredHeight! * shapeAspect : undefined;
  const measuredOtherHeight = bagW !== undefined && bagH === undefined ? measuredWidth! / Math.max(0.1, shapeAspect) : undefined;

  const miniByMeasurement = isMiniCue
    || (bagH !== undefined && bagH <= 30)
    || (bagW !== undefined && bagH !== undefined && bagW <= 24 && bagH <= 32);
  const miniByCapacity = capacity !== undefined && capacity <= 12;
  const isMini = (miniByMeasurement || miniByCapacity) && family !== 'clutch' && family !== 'waist';

  // Measurements win over capacity: only use explicit 20–30L capacity for the
  // wide-commuter tier when no bagHeight measurement exists.
  const wideCommuter = family === 'backpack' && !isMini && (
    isWideCue
    || shapeAspect >= 1.05
    || (measuredHeight !== undefined
      ? measuredHeight >= 103
      : capacity !== undefined && capacity >= 20 && capacity <= 30)
  );

  if (family === 'clutch' || family === 'handbag' || family === 'waist') {
    const baseRange = family === 'waist' ? [50, 69] as const : BAG_TARGET_RANGES.smallClutchWidth;
    let px: number;
    if (measuredWidth !== undefined) px = clamp(measuredWidth, baseRange[0], 104);
    else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, baseRange[0], 104);
    else if (capacity !== undefined) px = clamp(50 + ((capacity - 1) / 7) * 19, 50, 91);
    else if (isLargeCue) px = 88;
    else px = rangeMid(baseRange);
    setByWidth(px);
    rationale.push(measuredWidth !== undefined ? 'width from bagWidth cm * px/cm' : hasCapacity ? 'width from explicit capacity' : 'subtype fallback');
  } else if (family === 'crossbody') {
    let px: number;
    if (measuredWidth !== undefined) px = clamp(measuredWidth, 54, 104);
    else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, 54, 104);
    else if (capacity !== undefined) {
      px = capacity <= 12 ? clamp(54 + ((capacity - 2) / 10) * 23, 54, 77) : clamp(77 + (capacity - 12) * 2.2, 77, 95);
    } else if (isLargeCue) px = 88;
    else px = rangeMid(BAG_TARGET_RANGES.smallCrossbodyWidth);
    setByWidth(px);
    rationale.push(measuredWidth !== undefined ? 'width from bagWidth cm' : hasCapacity ? 'width from explicit capacity' : isLargeCue ? 'large cue' : 'small crossbody fallback');
  } else if (family === 'tote') {
    let px: number;
    if (measuredWidth !== undefined) px = clamp(measuredWidth, 76.8, 103.68);
    else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, 76.8, 103.68);
    else if (capacity !== undefined) px = clamp(76.8 + ((capacity - 8) / 27) * 26.88, 76.8, 103.68);
    else if (isLargeCue) px = 100;
    else px = rangeMid(BAG_TARGET_RANGES.regularToteWidth);
    setByWidth(px);
    rationale.push(measuredWidth !== undefined ? 'tote width from bagWidth cm clamped to 20–27%' : hasCapacity ? 'tote width from explicit capacity' : 'tote fallback 20–27%');
  } else if (family === 'backpack') {
    if (isMini) {
      const px = clamp(measuredHeight ?? (capacity !== undefined ? 50 + ((capacity - 5) / 7) * 30 : 62), 50, 80);
      setByHeight(px);
      rationale.push('mini backpack -> small accessory size');
    } else if (wideCommuter) {
      const px = clamp(measuredHeight ?? (capacity !== undefined ? 103 + clamp((capacity - 20) / 10, 0, 1) * 15 : 110), 103, 118);
      setByHeight(px);
      rationale.push('wide/20–30L commuter backpack -> 43–49% height');
    } else if (measuredHeight !== undefined) {
      const px = wideCommuter ? clamp(measuredHeight, 103, 118) : clamp(measuredHeight, 86, 106);
      setByHeight(px);
      rationale.push(wideCommuter ? 'wide commuter backpack height from bagHeight cm (43–49%)' : 'commuter backpack height from bagHeight cm (36–44%)');
    } else if (capacity !== undefined) {
      const px = clamp(86 + clamp((capacity - 10) / 20, 0, 1) * 20, 86, 106);
      setByHeight(px);
      rationale.push('commuter backpack height from capacity');
    } else {
      setByHeight(rangeMid(BAG_TARGET_RANGES.commuterBackpackHeight));
      rationale.push('commuter backpack fallback 36–44%');
    }
  } else if (family === 'outdoor_backpack') {
    let px: number;
    if (isMini) {
      px = clamp(measuredHeight ?? (capacity !== undefined ? 50 + clamp((capacity - 5) / 7, 0, 1) * 30 : 62), 50, 80);
      setByHeight(px);
      rationale.push('mini outdoor backpack -> small accessory size');
    } else if (measuredHeight !== undefined) {
      if (measuredHeight < 86 && family === 'outdoor_backpack' && isCommute && !OUTDOOR_CUE.test(name)) {
        px = clamp(measuredHeight, 86, 106);
        rationale.push('daypack/commuter measured height -> commuter range');
      } else if (measuredHeight < 110) {
        px = clamp(measuredHeight, 86, 110);
        rationale.push('outdoor pack measured height below 20L tier');
      } else if (measuredHeight <= 118) {
        px = clamp(measuredHeight, 110, 118);
        rationale.push('20–24L outdoor pack height from bagHeight cm (46–49%)');
      } else {
        px = clamp(measuredHeight, 118, 134);
        rationale.push('25–30L outdoor pack height from bagHeight cm (49–56%)');
      }
      setByHeight(px);
    } else if (capacity !== undefined) {
      if (capacity <= 24) px = clamp(110 + ((capacity - 20) / 4) * 8, 110, 118);
      else px = clamp(118 + ((capacity - 25) / 5) * 16, 118, 134);
      setByHeight(px);
      rationale.push('outdoor pack height from explicit capacity');
    } else {
      setByHeight(rangeMid(BAG_TARGET_RANGES.outdoor20to24LHeight));
      rationale.push('outdoor pack fallback 20–24L tier');
    }
  } else if (family === 'travel_duffel' || family === 'suitcase') {
    if (isMini && measuredHeight !== undefined) {
      setByHeight(clamp(measuredHeight, 50, 80));
      rationale.push('mini travel bag -> small accessory');
    } else if (primaryAxis === 'width') {
      let px: number;
      if (measuredWidth !== undefined) px = clamp(measuredWidth, 115, 146);
      else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, 115, 146);
      else if (capacity !== undefined) px = clamp(115 + clamp((capacity - 20) / 40, 0, 1) * 31, 115, 146);
      else px = rangeMid(BAG_TARGET_RANGES.horizontalTravelWidth);
      setByWidth(px);
      rationale.push('horizontal travel bag -> width 30–38%');
    } else {
      let px: number;
      if (measuredHeight !== undefined) px = clamp(measuredHeight, 118, 144);
      else if (measuredOtherHeight !== undefined) px = clamp(measuredOtherHeight, 118, 144);
      else if (capacity !== undefined) px = clamp(118 + clamp((capacity - 20) / 50, 0, 1) * 26, 118, 144);
      else px = rangeMid(BAG_TARGET_RANGES.verticalTravelHeight);
      setByHeight(px);
      rationale.push('vertical travel bag -> height 49–60%');
    }
  } else if (family === 'shoulder' || family === 'briefcase') {
    let px: number;
    if (measuredWidth !== undefined) px = clamp(measuredWidth, 54, 104);
    else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, 54, 104);
    else if (isLargeCue) px = 98;
    else if (isMini || capacity !== undefined && capacity <= 6) px = 66;
    else px = family === 'briefcase' ? 90 : 85;
    setByWidth(px);
    rationale.push(measuredWidth !== undefined ? 'width from bagWidth cm' : 'shoulder/briefcase fallback');
  } else {
    if (primaryAxis === 'height') {
      const px = clamp(measuredHeight ?? (measuredOtherHeight ?? 92), 60, 106);
      setByHeight(px);
    } else {
      let px: number;
      if (measuredWidth !== undefined) px = clamp(measuredWidth, 54, 104);
      else if (measuredOtherWidth !== undefined) px = clamp(measuredOtherWidth, 54, 104);
      else if (isLargeCue) px = 96;
      else px = hasEvidence ? 88 : 84;
      setByWidth(px);
    }
    rationale.push(hasEvidence ? 'generic bag geometry from size evidence' : 'unknown bag fallback');
  }

  const largeByDimension = primaryAxis === 'height'
    ? targetHeightPx >= 86
    : targetWidthPx >= 95 || targetHeightPx >= 86;
  let sizeClass: BagSizeClass;
  if (family === 'tote') {
    const largeTote = targetWidthPx >= 95
      || (bagW !== undefined && bagW >= 42)
      || (bagH !== undefined && bagH >= 40)
      || (capacity !== undefined && capacity >= 25)
      || isLargeCue;
    sizeClass = largeTote ? 'large' : 'medium';
  } else if (family === 'backpack' || family === 'outdoor_backpack') {
    if (isMini && primaryPx <= 80) sizeClass = 'small';
    else if (targetHeightPx >= 86) sizeClass = 'large';
    else if (targetHeightPx < 80) sizeClass = 'small';
    else sizeClass = 'medium';
  } else if (family === 'clutch' || family === 'waist') {
    if (targetWidthPx > 77 || (bagW !== undefined && bagW >= 32) || isLargeCue) sizeClass = targetWidthPx >= 95 ? 'medium' : 'medium';
    else sizeClass = 'small';
  } else if (family === 'handbag') {
    if (targetWidthPx >= 95 || (bagW !== undefined && bagW >= 42) || (bagH !== undefined && bagH >= 40)) sizeClass = 'large';
    else if (targetWidthPx <= 77 && targetHeightPx <= 80 && !isLargeCue) sizeClass = 'small';
    else sizeClass = 'medium';
  } else if (family === 'crossbody') {
    if (targetWidthPx >= 95 || (bagW !== undefined && bagW >= 42) || (bagH !== undefined && bagH >= 40)) sizeClass = 'large';
    else if (targetWidthPx <= 77 && targetHeightPx <= 80 && !isLargeCue) sizeClass = 'small';
    else sizeClass = 'medium';
  } else if (family === 'shoulder' || family === 'briefcase') {
    if (targetWidthPx <= 77 && targetHeightPx <= 80 && (isMini || capacity !== undefined && capacity <= 6)) sizeClass = 'small';
    else if (largeByDimension || (bagW !== undefined && bagW >= 42) || isLargeCue) sizeClass = 'large';
    else sizeClass = 'medium';
  } else if (TRAVEL_FAMILIES.has(family)) {
    const tinyMeasured = (bagH !== undefined && bagH <= 30 && bagW !== undefined && bagW <= 32 && !isLargeCue);
    if (tinyMeasured) sizeClass = 'small';
    else if (primaryPx >= 86 || (primaryAxis === 'width' && targetWidthPx >= 115)) sizeClass = 'large';
    else if (primaryPx < 80) sizeClass = 'small';
    else sizeClass = 'medium';
  } else {
    if (primaryAxis === 'height') {
      sizeClass = targetHeightPx >= 86 ? 'large' : targetHeightPx < 50 ? 'small' : 'medium';
    } else if (targetWidthPx <= 77 && targetHeightPx <= 80) {
      sizeClass = 'small';
    } else if (targetWidthPx >= 95 || targetHeightPx >= 86) {
      sizeClass = 'large';
    } else {
      sizeClass = 'medium';
    }
  }
  if (!hasEvidence) {
    // Bare-category fallbacks still decide strategy, but keep old simple
    // compositions stable by exposing legacy frame dimensions.
    if (family === 'unknown') sizeClass = 'medium';
  }

  const layoutMode: BagLayoutMode = sizeClass === 'small'
    ? 'accessory'
    : sizeClass === 'large'
      ? 'dedicated'
      : 'adaptive';
  const legacy = defaultLegacyFrame(family, sizeClass);
  const targetWidthPct = (targetWidthPx / BAG_BOARD_WIDTH_PX) * 100;
  const targetHeightPct = (targetHeightPx / BAG_BOARD_HEIGHT_PX) * 100;

  return {
    family,
    sizeClass,
    layoutMode,
    orientation,
    primaryAxis,
    targetWidthPx,
    targetHeightPx,
    targetWidthPct,
    targetHeightPct,
    shapeAspect: Math.max(0.25, shapeAspect),
    renderBox,
    hasBodyBox: Boolean(bodyBoxInput),
    hasEvidence,
    evidenceSource,
    ...(capacity !== undefined ? { capacityLiters: capacity } : {}),
    ...(bagW !== undefined || bagH !== undefined || bagD !== undefined || strap !== undefined
      ? {
          sizeCm: {
            ...(bagW !== undefined ? { width: bagW } : {}),
            ...(bagH !== undefined ? { height: bagH } : {}),
            ...(bagD !== undefined ? { depth: bagD } : {}),
            ...(strap !== undefined ? { strapLength: strap } : {}),
          },
        }
      : {}),
    longStrap,
    legacyFrameWidthPct: legacy.w,
    legacyFrameHeightPct: legacy.h,
    rationale: rationale.join('; '),
  };
}

/** Backward-compatible helper for bag measurement reference tests. Bags are
 * sized by resolveBagLayout targets now; no cross-category px conversion is
 * applied through measurementFrameScale. */
export function bagMeasurementFrameScale(): number {
  return 1;
}
