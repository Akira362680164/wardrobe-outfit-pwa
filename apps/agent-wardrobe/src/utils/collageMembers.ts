import type {
  Garment,
  ImageRef,
  OutfitLayoutMember,
  WishlistAssessment,
  WishlistItem,
} from '../contract';
import type { JointCollageItem } from '../components/OutfitCollage';
import { pickPrimaryImage } from './collageLayout';

export type SuggestedOutfit = WishlistAssessment['suggestedOutfits'][number];
export type WishlistPreviewMode = 'simulated' | 'owned-only';

export const WISHLIST_PREVIEW_LABEL = '模拟预览 · 含未购候选';
export const WISHLIST_OWNED_ONLY_LABEL = '仅显示已核对的自有单品';

export interface OwnedCollageMembers {
  itemIds: string[];
  /** Original slot index for each kept member (first valid occurrence). */
  sourceIndices: number[];
  items: JointCollageItem[];
  layoutMembers: OutfitLayoutMember[];
}

export interface WishlistOutfitPreview {
  mode: WishlistPreviewMode;
  label: string;
  scopeNote: string;
  items: JointCollageItem[];
  layoutMembers: OutfitLayoutMember[];
  ownedCount: number;
  unverifiedOwnedCount: number;
  candidateIndex: number | null;
  candidateKey: string | null;
  ownedKeys: string[];
  candidateMissingImage: boolean;
}

export type WishlistPreviewTarget =
  | { kind: 'candidate'; key: string; focus: 'product' }
  | { kind: 'owned'; key: string; garmentId: string };

const LAYOUT_LAYER_ROLES: ReadonlySet<string> = new Set(['shell', 'outer', 'mid', 'base']);
const LAYOUT_BODY_ZONES: ReadonlySet<string> = new Set([
  'head',
  'upper',
  'one_piece',
  'lower',
  'feet',
  'bag',
  'ear',
  'neck',
  'wrist',
  'waist',
  'chest',
  'other',
]);
const LAYOUT_MEMBER_KEYS: ReadonlySet<string> = new Set([
  'garmentId',
  'layerRole',
  'layerOrder',
  'bodyZone',
]);

export function isValidCollageId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

export function ownedCollageKey(id: string): string {
  return `owned/${id}`;
}

export function wishlistCollageKey(id: string): string {
  return `wishlist/${id}`;
}

/** Only active purchase intentions belong in a simulated outfit. */
export function isWishlistCandidatePreviewable(
  candidate: Pick<WishlistItem, 'status'>,
): boolean {
  return candidate.status === 'interested';
}

export function hasUsableCollageImage(
  resource?: { readonly images?: readonly ImageRef[] | null } | null,
): boolean {
  const images = resource?.images;
  const image = pickPrimaryImage(images ? [...images] : null);
  return Boolean(image && (image.thumbUrl || image.originalUrl));
}

function normalizeLayoutMember(
  raw: unknown,
  memberIds: ReadonlySet<string>,
): OutfitLayoutMember | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!LAYOUT_MEMBER_KEYS.has(key) && value[key] !== undefined) return null;
  }
  const garmentId = value.garmentId;
  if (!isValidCollageId(garmentId) || !memberIds.has(garmentId)) return null;
  const layerRole = value.layerRole;
  if (
    layerRole !== undefined &&
    (typeof layerRole !== 'string' || !LAYOUT_LAYER_ROLES.has(layerRole))
  ) {
    return null;
  }
  const layerOrder = value.layerOrder;
  if (
    layerOrder !== undefined &&
    !(
      typeof layerOrder === 'number' &&
      Number.isInteger(layerOrder) &&
      layerOrder >= 0 &&
      layerOrder <= 9
    )
  ) {
    return null;
  }
  const bodyZone = value.bodyZone;
  if (
    bodyZone !== undefined &&
    (typeof bodyZone !== 'string' || !LAYOUT_BODY_ZONES.has(bodyZone))
  ) {
    return null;
  }
  const member: OutfitLayoutMember = { garmentId };
  if (layerRole !== undefined) {
    member.layerRole = layerRole as NonNullable<OutfitLayoutMember['layerRole']>;
  }
  if (layerOrder !== undefined) member.layerOrder = layerOrder as number;
  if (bodyZone !== undefined) {
    member.bodyZone = bodyZone as NonNullable<OutfitLayoutMember['bodyZone']>;
  }
  return member;
}

/** Validate layout metadata per contract and keep the first valid entry per member. */
export function normalizeLayoutMembers(
  layoutMembers: readonly OutfitLayoutMember[] | null | undefined,
  memberIds: ReadonlySet<string>,
): OutfitLayoutMember[] {
  const result: OutfitLayoutMember[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(layoutMembers) ? layoutMembers : [];
  for (const raw of list) {
    const member = normalizeLayoutMember(raw, memberIds);
    if (!member || seen.has(member.garmentId)) continue;
    seen.add(member.garmentId);
    result.push(member);
  }
  return result;
}

/** Deduplicate valid member ids in first-seen order without dropping no-image entries. */
export function buildOwnedCollageMembers(
  itemIds: readonly string[] | null | undefined,
  garmentMap?: ReadonlyMap<string, Garment> | null,
  layoutMembers?: readonly OutfitLayoutMember[] | null,
): OwnedCollageMembers {
  const ids: string[] = [];
  const sourceIndices: number[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(itemIds) ? itemIds : [];
  list.forEach((rawId, index) => {
    if (!isValidCollageId(rawId) || seen.has(rawId)) return;
    seen.add(rawId);
    ids.push(rawId);
    sourceIndices.push(index);
  });
  return {
    itemIds: ids,
    sourceIndices,
    items: ids.map((id) => ({ id, garment: garmentMap?.get(id) })),
    layoutMembers: normalizeLayoutMembers(layoutMembers, seen),
  };
}

/**
 * Build one simulated wishlist outfit: verified owned members plus at most one
 * unpurchased candidate. Candidate stays a WishlistItem (never a fake Garment),
 * gets no layout metadata, and keeps a `wishlist/` key separate from `owned/`.
 */
export function buildWishlistOutfitPreview(
  candidate: WishlistItem,
  suggestion: SuggestedOutfit,
  garmentMap?: ReadonlyMap<string, Garment> | null,
): WishlistOutfitPreview {
  const rawIds = Array.isArray(suggestion.itemIds) ? suggestion.itemIds : [];
  const uniqueIds: string[] = [];
  const seenIds = new Set<string>();
  for (const rawId of rawIds) {
    if (!isValidCollageId(rawId) || seenIds.has(rawId)) continue;
    seenIds.add(rawId);
    uniqueIds.push(rawId);
  }

  const ownedIds: string[] = [];
  const ownedKeys: string[] = [];
  const items: JointCollageItem[] = [];
  for (const id of uniqueIds) {
    const garment = garmentMap?.get(id);
    if (!garment) continue;
    ownedIds.push(id);
    ownedKeys.push(ownedCollageKey(id));
    items.push({ id, garment });
  }
  const unverifiedOwnedCount = uniqueIds.length - ownedIds.length;
  const layoutMembers = normalizeLayoutMembers(suggestion.layoutMembers, new Set(ownedIds));

  const rawConvertedId = candidate.convertedGarmentId;
  const convertedId = isValidCollageId(rawConvertedId) ? rawConvertedId : null;
  const convertedInOutfit = convertedId !== null && ownedIds.includes(convertedId);
  const candidateAllowed =
    isValidCollageId(candidate.id) &&
    isWishlistCandidatePreviewable(candidate) &&
    !convertedInOutfit;

  let mode: WishlistPreviewMode = 'simulated';
  let label = WISHLIST_PREVIEW_LABEL;
  let scopeNote = '仅使用已核对的自有单品与未购候选，未购候选不计入衣橱。';
  if (!candidateAllowed) {
    mode = 'owned-only';
    label = WISHLIST_OWNED_ONLY_LABEL;
    if (convertedInOutfit) {
      scopeNote = '已转购候选已在组合中，只绘制一次，不重复加入。';
    } else if (candidate.status === 'rejected') {
      scopeNote = '该商品已标记为不考虑，仅显示已核对的自有单品。';
    } else if (candidate.status === 'archived') {
      scopeNote = '归档候选不参与预览，仅显示已核对的自有单品。';
    } else if (candidate.status === 'purchased') {
      scopeNote = '已购候选不重复加入预览，仅显示已核对的自有单品。';
    } else {
      scopeNote = '仅显示已核对的自有单品。';
    }
  }
  if (unverifiedOwnedCount > 0) {
    scopeNote += '部分成员未在衣橱中核对，未加入预览。';
  }

  let candidateIndex: number | null = null;
  let candidateKey: string | null = null;
  let candidateMissingImage = false;
  if (candidateAllowed) {
    candidateIndex = items.length;
    candidateKey = wishlistCollageKey(candidate.id);
    items.push({ id: candidate.id, candidate });
    candidateMissingImage = !hasUsableCollageImage(candidate);
  }

  return {
    mode,
    label,
    scopeNote,
    items,
    layoutMembers,
    ownedCount: ownedIds.length,
    unverifiedOwnedCount,
    candidateIndex,
    candidateKey,
    ownedKeys,
    candidateMissingImage,
  };
}

/** Resolve a clicked preview layer by index so crossed ids never collide. */
export function resolveWishlistPreviewTarget(
  preview: WishlistOutfitPreview,
  index: number,
): WishlistPreviewTarget | null {
  if (!Number.isInteger(index) || index < 0 || index >= preview.items.length) return null;
  const item = preview.items[index]!;
  if (preview.candidateIndex !== null && index === preview.candidateIndex) {
    if (!item.candidate) return null;
    return { kind: 'candidate', key: wishlistCollageKey(item.id), focus: 'product' };
  }
  if (item.candidate || !item.garment) return null;
  return { kind: 'owned', key: ownedCollageKey(item.id), garmentId: item.id };
}
