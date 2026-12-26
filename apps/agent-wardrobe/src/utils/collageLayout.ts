import type { ImageRef } from '../contract';
import { measurementFrameScale, usableGarmentMeasurements } from './measurements';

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
  measurements?: unknown;
  warmth?: number;
  layerRole?: LayoutLayerRole;
  layerOrder?: number;
  bodyZone?: LayoutBodyZone;
  foregroundBox?: ImageForegroundBox;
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

const OUTER_TOP_SUBCATEGORIES = new Set([
  'overcoat',
  'trench_coat',
  'down_jacket',
  'padded_fleece',
  'suit_jacket',
  'denim_jacket',
  'baseball_jacket',
  'jacket',
  'leather_jacket',
  'fur',
  'cape',
  'hardshell',
  'softshell',
  'wind_shell',
  'down_vest',
  'insulated_jacket',
  'raincoat',
  'blazer',
  'bomber_jacket',
  'fleece_jacket',
]);

export function roleForCategory(category?: string, subcategory?: string): CollageRole {
  switch (category) {
    case 'tops':
      return subcategory && OUTER_TOP_SUBCATEGORIES.has(subcategory) ? 'outer' : 'top';
    case 'one_piece':
      return 'one_piece';
    case 'pants':
    case 'skirts':
      return 'bottom';
    case 'shoes':
      return 'shoes';
    case 'bags':
      return 'bag';
    case 'hats':
      return 'hat';
    case 'jewelry':
    case 'accessories':
      return 'accessory';
    default:
      return 'other';
  }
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

type AccessoryAnchor = 'ear' | 'neck' | 'wrist' | 'head' | 'waist' | 'chest' | 'shoes' | 'bag';
type Rect = Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>;

const SUBCATEGORY_ANCHOR: Record<string, AccessoryAnchor> = {
  // neck
  necklace: 'neck',
  pendant: 'neck',
  tie: 'neck',
  bow_tie: 'neck',
  scarf: 'neck',
  scarf_shawl: 'neck',
  silk_scarf: 'neck',
  neck_gaiter: 'neck',
  // ear
  earrings: 'ear',
  // head
  hair_accessory: 'head',
  hair_tie: 'head',
  glasses: 'head',
  sunglasses: 'head',
  // wrist / hands
  bracelet_bangle: 'wrist',
  ring: 'wrist',
  watch: 'wrist',
  gloves: 'wrist',
  thermal_gloves: 'wrist',
  cufflinks: 'wrist',
  // waist
  belt_chain: 'waist',
  // chest
  brooch: 'chest',
  // feet
  socks: 'shoes',
  anklet: 'shoes',
  legwarmers: 'shoes',
};

export function bodyZoneForItem(item: LayoutItem): LayoutBodyZone {
  if (item.bodyZone) return item.bodyZone;
  const role = roleForCategory(item.category, item.subcategory);
  if (role === 'outer' || role === 'top') return 'upper';
  if (role === 'one_piece') return 'one_piece';
  if (role === 'bottom') return 'lower';
  if (role === 'shoes') return 'feet';
  if (role === 'bag') return 'bag';
  if (role === 'hat') return 'head';
  if (role === 'accessory') {
    const anchor = accessoryAnchor(item, role);
    if (anchor === 'shoes') return 'feet';
    return anchor ?? 'other';
  }
  return 'other';
}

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

function visibleAreaScore(p: CollagePlacement, item: LayoutItem): number {
  const fg = usableForegroundBox(item.foregroundBox);
  const factor = fg ? (fg.fillRatio ?? fg.w * fg.h) : 1;
  return p.w * p.h * factor;
}

function applyForegroundCompensation(p: CollagePlacement, item: LayoutItem): void {
  const fg = usableForegroundBox(item.foregroundBox);
  if (!fg) return;
  const maxDim = Math.max(fg.w, fg.h);
  if (fg.w >= 0.85 && fg.h >= 0.85) return;
  const rawGain = 0.88 / Math.max(0.5, maxDim);
  const gain = Math.min(1.25, Math.max(1.0, rawGain));
  if (gain <= 1.001) return;
  const w = round2(p.w * gain);
  const h = round2(p.h * gain);
  Object.assign(p, bounded(p.x + (p.w - w) / 2, p.y + (p.h - h) / 2, w, h));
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
 * 16:10主题纸面上的透明单品叠放布局，坐标均为画布百分比。
 * 槽位决定构图，平铺可见面积独立决定前后：大件打底、小件置前，同时控制遮挡。
 * 路径 A 严格保留已验收的 4/5 件黄金比例并按语义层序排上装；
 * 路径 B 为 3+ 上装、连衣裙+多层与多饰品提供无溢出横向分带布局。
 */
export function buildCollageLayout(items: LayoutItem[]): CollagePlacement[] {
  const count = items.length;
  if (count === 0) return [];

  const roles = items.map((item) => effectiveRole(item));
  const useGolden = shouldUseGoldenPath(items, roles);

  const placements = new Array<CollagePlacement>(count);
  const lockedBags = new Set<number>();

  if (useGolden) {
    assignGoldenTemplate(items, roles, placements);
  } else {
    assignAdaptiveBands(items, roles, placements, lockedBags);
  }

  fitGarmentFrames(items, placements, lockedBags);

  if (count > 1) {
    for (const p of placements) {
      if (['outer', 'top', 'one_piece', 'bottom'].includes(p.role)) {
        applyMeasurementScale(p, items[p.itemIndex]!);
        applyForegroundCompensation(p, items[p.itemIndex]!);
      }
    }
  }

  const orderedUpper = sortUpperIndices(
    items,
    roles.flatMap((r, i) => (r === 'outer' || r === 'top' ? [i] : [])),
  );
  const upperAnchorIdx = orderedUpper[0];

  placeSemanticAccessories(items, placements, lockedBags, upperAnchorIdx, !useGolden);

  // The approved shoe adjustment is linear (not image manipulation): keep
  // the same center, decrease width/height by 12%, and leave hit zones intact.
  if (count > 1) {
    for (const shoe of placements.filter((p) => p.role === 'shoes')) {
      const w = round2(shoe.w * 0.88);
      const h = round2(shoe.h * 0.88);
      Object.assign(shoe, bounded(shoe.x + (shoe.w - w) / 2, shoe.y + (shoe.h - h) / 2, w, h));
    }
  }
  if (count > 1) {
    for (const p of placements.filter((p) => p.role === 'shoes' || p.role === 'bag')) {
      applyMeasurementScale(p, items[p.itemIndex]!);
      applyForegroundCompensation(p, items[p.itemIndex]!);
    }
  }

  placements.forEach((p) => fitRotatedFrame(p));

  // z-index is strictly independent of horizontal wearing order:
  // larger visible silhouettes stay behind smaller items so coats never swallow inner layers.
  const upperRankMap = new Map<number, number>();
  orderedUpper.forEach((idx, rank) => upperRankMap.set(idx, rank));

  [...placements]
    .sort((a, b) => {
      const diff = visibleAreaScore(b, items[b.itemIndex]!) - visibleAreaScore(a, items[a.itemIndex]!);
      if (Math.abs(diff) > 0.01) return diff;
      const aInner = upperRankMap.get(a.itemIndex) ?? (['outer', 'top', 'one_piece', 'bottom'].includes(a.role) ? -1 : 100);
      const bInner = upperRankMap.get(b.itemIndex) ?? (['outer', 'top', 'one_piece', 'bottom'].includes(b.role) ? -1 : 100);
      if (aInner !== bInner) return aInner - bInner;
      return a.z - b.z;
    })
    .forEach((placement, index) => {
      placement.z = index + 1;
    });

  return placements;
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
        const found = roles.findIndex((candidate, idx) => !used[idx] && candidate === role);
        if (found !== -1) {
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
          picked = used.findIndex((flag) => !flag);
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
    const layerSpecs = [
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
    // 4+ upper garments (with or without bottoms): dynamic step keeping every piece >= 20% wide
    const bandRight = hasLower ? 64 : 96;
    const minW = hasLower ? 20 : 22;
    const w = Math.max(minW, Math.min(34, (bandRight - 3) * (hasLower ? 0.56 : 0.44) - Math.max(0, upperCount - 3) * 2.5));
    const maxStart = Math.max(3, bandRight - w);
    const step = upperCount > 1 ? (maxStart - 3) / (upperCount - 1) : 0;
    upperSorted.forEach((idx, i) => {
      const t = i / Math.max(1, upperCount - 1);
      const y = 4 + t * (hasLower ? 24 : 22);
      const h = Math.max(50, (hasLower ? 78 : 80) - t * 24);
      const rot = -3 + t * 5;
      assign(idx, 3 + i * step, y, w, h, rot, i === 0 ? 'hero' : 'secondary');
    });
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
  lowers.forEach((idx, i) => {
    const x = upperCount >= 3 ? 65 + i * 3 : hasOnePiece ? 67 + i * 3 : 58 + i * 3;
    const w = upperCount >= 3 ? 31 : hasOnePiece ? 29 : 36;
    const h = 70;
    assign(idx, x, 6 + i * 3, w, h, 3.5 - i, 'secondary');
  });

  // 3. Shoes (anchored below lower hem / dress hem; fine-tuned in placeSemanticAccessories)
  shoes.forEach((idx, i) => {
    const item = items[idx]!;
    const isLongBoot = ['long_boots', 'hiking_boots', 'rain_boots'].includes(item.subcategory ?? '');
    const w = isLongBoot ? 23 : 32;
    const h = isLongBoot ? 41 : 25;
    const x = Math.min(96 - w, (hasOnePiece ? 72 : 65) + i * 6);
    const y = isLongBoot ? 55 : 71;
    assign(idx, x, y, w, h, i === 0 ? 2 : -2, 'accent');
  });

  // 4. Bags: when upperCount >= 3, retreat primary bag to outer bottom-left per approved UX decision
  bags.forEach((idx, i) => {
    const item = items[idx]!;
    const sub = item.subcategory ?? '';
    const small = sub === 'clutch';
    const large = ['backpack', 'luggage', 'duffel_bag', 'hiking_backpack', 'suitcase'].includes(sub);
    const w = small ? 19 : large ? 25 : 22;
    const h = small ? 22 : large ? 38 : 28;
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
  restAcc.forEach((idx, i) => {
    const slot = EXTRA_ACCENT_SLOTS[i % EXTRA_ACCENT_SLOTS.length]!;
    assign(idx, slot.x, slot.y, slot.w, slot.h, slot.rot, 'accent');
  });

  // 6. Unknown / uncategorized items go to conservative bottom/side safe area (never hat slot!)
  others.forEach((idx, i) => {
    const slot = OTHER_SAFE_SLOTS[i % OTHER_SAFE_SLOTS.length]!;
    const cycle = Math.floor(i / OTHER_SAFE_SLOTS.length);
    const dx = cycle === 0 ? 0 : (cycle % 2 === 1 ? 4 : -4) * Math.ceil(cycle / 2);
    const dy = cycle === 0 ? 0 : -3 * cycle;
    assign(idx, slot.x + dx, slot.y + dy, slot.w, slot.h, slot.rot, 'accent');
  });
}

function accessoryAnchor(item: LayoutItem, role: CollageRole): AccessoryAnchor | null {
  if (item.bodyZone) {
    switch (item.bodyZone) {
      case 'ear':
      case 'neck':
      case 'wrist':
      case 'head':
      case 'waist':
      case 'chest':
      case 'bag': return item.bodyZone;
      case 'feet': return 'shoes';
      case 'other': return null;
      default: break;
    }
  }
  if (role === 'hat') return 'head';
  if (role === 'shoes' || role === 'bag') return role;
  if (role !== 'accessory') return null;
  if (item.subcategory && SUBCATEGORY_ANCHOR[item.subcategory]) return SUBCATEGORY_ANCHOR[item.subcategory];
  // Backward-compatible fallback for uncategorized records; never reclassify
  // genuine tops or invent a jewelry member from a color or generic note.
  const name = item.name ?? '';
  if (/耳饰|耳环|耳钉|耳坠|earrings?/i.test(name)) return 'ear';
  if (/手链|手镯|手饰|腕表|手表|戒指|手套|袖扣|bracelet|bangle|wristwatch|watch\b|gloves?|\bring\b|cufflink/i.test(name)) return 'wrist';
  if (/项链|颈链|吊坠|围巾|丝巾|领带|领结|披肩|脖套|necklace|pendant|scarf|shawl|necktie|bow\s*tie|neck\s*gaiter/i.test(name)) return 'neck';
  if (/发饰|发夹|发圈|发绳|眼镜|墨镜|太阳镜|hairpin|hair\s*clip|hair\s*tie|glasses|sunglasses/i.test(name)) return 'head';
  if (/腰带|腰链|belt/i.test(name)) return 'waist';
  if (/胸针|brooch/i.test(name)) return 'chest';
  if (/短袜|长袜|脚链|袜套|socks?|anklet|legwarmer/i.test(name)) return 'shoes';
  return null;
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
  const mainCount = placements.filter((p) => ['outer', 'top', 'one_piece', 'bottom'].includes(p.role)).length;
  for (const p of placements) {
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
  const onePiece = placements.find((p) => p.role === 'one_piece');
  const bottom = placements.find((p) => p.role === 'bottom');
  const anchor = primaryUpper ?? onePiece ?? bottom;
  if (!anchor) return;

  const coreGarments = placements
    .filter((p) => ['outer', 'top', 'one_piece', 'bottom'].includes(p.role))
    .map(innerCoreRect);

  const taken: Rect[] = [];
  for (const idx of lockedBags) {
    const bp = placements[idx];
    if (bp) taken.push({ x: bp.x, y: bp.y, w: bp.w, h: bp.h });
  }

  const ax = anchor.x;
  const ay = anchor.y;
  const aw = anchor.w;
  const ah = anchor.h;
  const anchorCenter = ax + aw / 2;

  const order: AccessoryAnchor[] = ['shoes', 'bag', 'ear', 'head', 'neck', 'wrist', 'chest', 'waist'];
  const entries = placements
    .flatMap((p) => {
      if (lockedBags.has(p.itemIndex)) return [];
      const kind = accessoryAnchor(items[p.itemIndex]!, p.role);
      return kind ? [{ p, kind, item: items[p.itemIndex]! }] : [];
    })
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));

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
      case 'bag': {
        const small = item.subcategory === 'clutch';
        const large = ['backpack', 'luggage', 'duffel_bag', 'hiking_backpack', 'suitcase'].includes(item.subcategory ?? '');
        const w = small ? 19 : large ? 28 : 24;
        const h = small ? 22 : large ? 40 : 30;
        if (!small && !large && p.w <= 27 && p.y >= 48 && (p.x <= 16 || p.x >= 66)) {
          candidates.push({ x: p.x, y: p.y, w: p.w, h: p.h });
        }
        candidates.push(rect(ax - 2, ay + ah * 0.66, w, h), rect(75, 42, w, h), rect(1, 45, w, h));
        break;
      }
      case 'ear':
        candidates.push(
          rect(ax - 3, ay + ah * 0.09, 11, 16),
          rect(ax - 3, ay + ah * 0.25, 11, 16),
          rect(ax + aw * 0.16 - 6, ay - 2, 11, 16),
        );
        break;
      case 'head':
        candidates.push(
          rect(anchorCenter + 9, ay - 4, 22, 20),
          rect(anchorCenter - 7, ay - 5, 22, 20),
          rect(anchorCenter - 24, ay - 5, 22, 20),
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
      if (!penalizeCoreOverlap || kind === 'bag' || kind === 'shoes') return accOverlap;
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
    if (!['shoes', 'bag', 'head'].includes(kind)) p.rot = 0;
    taken.push(best);
  }
}

export function pickPrimaryImage(images?: ImageRef[] | null): ImageRef | null {
  if (!images || images.length === 0) return null;
  return images.find((image) => image.isPrimary) ?? images[0] ?? null;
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
