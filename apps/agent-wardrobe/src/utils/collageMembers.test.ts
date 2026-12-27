import { describe, expect, it } from 'vitest';
import type { Garment, ImageRef, OutfitLayoutMember, WishlistItem } from '../contract';
import {
  buildOwnedCollageMembers,
  buildWishlistOutfitPreview,
  hasUsableCollageImage,
  isWishlistCandidatePreviewable,
  ownedCollageKey,
  resolveWishlistPreviewTarget,
  WISHLIST_OWNED_ONLY_LABEL,
  WISHLIST_PREVIEW_LABEL,
  wishlistCollageKey,
  type SuggestedOutfit,
} from './collageMembers';

function makeImage(id: string): ImageRef {
  return {
    assetId: `asset-${id}`,
    thumbUrl: `thumb-${id}`,
    originalUrl: `original-${id}`,
    expiresAt: '2027-01-01T00:00:00Z',
    isPrimary: true,
  };
}

function makeGarment(id: string, overrides: Partial<Garment> = {}): Garment {
  return {
    id,
    revision: 1,
    name: `garment-${id}`,
    category: 'tops',
    subcategory: 't_shirt',
    colors: { mode: 'single', primary: 'black' },
    seasons: ['autumn'],
    styles: ['casual'],
    locationId: 'home',
    status: 'active',
    wornDates: [],
    images: [makeImage(id)],
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  } as Garment;
}

function makeWishlist(id: string, overrides: Partial<WishlistItem> = {}): WishlistItem {
  return {
    id,
    revision: 1,
    name: `wish-${id}`,
    category: 'tops',
    subcategory: 'shirt',
    colors: { mode: 'single', primary: 'white' },
    seasons: ['autumn'],
    styles: ['casual'],
    status: 'interested',
    images: [makeImage(id)],
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  } as WishlistItem;
}

function makeSuggestion(itemIds: string[], layoutMembers?: OutfitLayoutMember[]): SuggestedOutfit {
  return {
    title: '合成推荐组合',
    itemIds,
    reason: '合成理由',
    ...(layoutMembers ? { layoutMembers } : {}),
  };
}

function mapOf(...garments: Garment[]): Map<string, Garment> {
  return new Map(garments.map((g) => [g.id, g]));
}

describe('owned collage members', () => {
  it('deduplicates invalid ids in first valid order and never drops no-image details', () => {
    const top = makeGarment('g-a');
    const noImage = makeGarment('g-b', { images: [] });
    const result = buildOwnedCollageMembers(
      [' g-a ', 'g-a', 'g-b', '', 'g-a', 'g-missing'],
      mapOf(top, noImage),
      [
        { garmentId: 'g-b', layerRole: 'base', layerOrder: 7, bodyZone: 'upper' },
        { garmentId: 'g-a', layerRole: 'outer', layerOrder: 1, bodyZone: 'upper' },
      ],
    );
    expect(result.itemIds).toEqual(['g-a', 'g-b', 'g-missing']);
    expect(result.sourceIndices).toEqual([1, 2, 5]);
    expect(result.items.map((item) => item.id)).toEqual(['g-a', 'g-b', 'g-missing']);
    expect(result.items[0]!.garment).toBe(top);
    expect(result.items[1]!.garment).toBe(noImage);
    expect(result.items[2]!.garment).toBeUndefined();
    expect(result.layoutMembers).toEqual([
      { garmentId: 'g-b', layerRole: 'base', layerOrder: 7, bodyZone: 'upper' },
      { garmentId: 'g-a', layerRole: 'outer', layerOrder: 1, bodyZone: 'upper' },
    ]);
  });

  it('validates layout metadata per contract and keeps out-of-order layer values intact', () => {
    const a = makeGarment('g-a');
    const b = makeGarment('g-b');
    const c = makeGarment('g-c');
    const result = buildOwnedCollageMembers(
      ['g-a', 'g-b', 'g-c'],
      mapOf(a, b, c),
      [
        { garmentId: 'g-b', layerRole: 'base', layerOrder: 8, bodyZone: 'upper' },
        { garmentId: 'g-a', layerRole: 'outer', layerOrder: 1, bodyZone: 'upper' },
        { garmentId: 'g-a', layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
        { garmentId: 'g-ghost', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
        { garmentId: 'g-c', layerRole: 'outer', layerOrder: 1.5, bodyZone: 'upper' },
        { garmentId: 'g-c', layerRole: 'outer', layerOrder: 10, bodyZone: 'upper' },
        {
          garmentId: 'g-c',
          layerRole: 'outer',
          layerOrder: 2,
          bodyZone: 'arm',
        } as unknown as OutfitLayoutMember,
        {
          garmentId: 'g-c',
          layerRole: 'base',
          layerOrder: 3,
          bodyZone: 'upper',
          extra: true,
        } as unknown as OutfitLayoutMember,
        { garmentId: 'g-c', layerRole: 'mid', layerOrder: 4 },
      ],
    );
    expect(result.itemIds).toEqual(['g-a', 'g-b', 'g-c']);
    expect(result.layoutMembers).toEqual([
      { garmentId: 'g-b', layerRole: 'base', layerOrder: 8, bodyZone: 'upper' },
      { garmentId: 'g-a', layerRole: 'outer', layerOrder: 1, bodyZone: 'upper' },
      { garmentId: 'g-c', layerRole: 'mid', layerOrder: 4 },
    ]);
  });
});

describe('wishlist simulated outfit preview', () => {
  it('uses contract wishlist statuses for candidate eligibility', () => {
    expect(isWishlistCandidatePreviewable(makeWishlist('w1', { status: 'interested' }))).toBe(true);
    expect(isWishlistCandidatePreviewable(makeWishlist('w2', { status: 'rejected' }))).toBe(false);
    expect(isWishlistCandidatePreviewable(makeWishlist('w3', { status: 'purchased' }))).toBe(false);
    expect(isWishlistCandidatePreviewable(makeWishlist('w4', { status: 'archived' }))).toBe(false);
  });

  it('adds one unpurchased candidate without mutating the suggestion or inventing metadata', () => {
    const top = makeGarment('top');
    const pants = makeGarment('pants', { category: 'pants', subcategory: 'jeans' });
    const layout: OutfitLayoutMember[] = [
      { garmentId: 'pants', layerRole: 'base', layerOrder: 6, bodyZone: 'lower' },
      { garmentId: 'w-cand', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
      { garmentId: 'top', layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
    ];
    const itemIds = ['top', 'pants', 'top', 'ghost'];
    const suggestion = makeSuggestion(itemIds, layout);
    const layoutSnapshot = layout.map((member) => ({ ...member }));
    const candidate = makeWishlist('w-cand', { status: 'interested' });
    const preview = buildWishlistOutfitPreview(candidate, suggestion, mapOf(top, pants));

    expect(preview.mode).toBe('simulated');
    expect(preview.label).toBe(WISHLIST_PREVIEW_LABEL);
    expect(preview.label).toBe('模拟预览 · 含未购候选');
    expect(preview.items.map((item) => item.id)).toEqual(['top', 'pants', 'w-cand']);
    expect(preview.ownedCount).toBe(2);
    expect(preview.unverifiedOwnedCount).toBe(1);
    expect(preview.candidateIndex).toBe(2);
    expect(preview.candidateKey).toBe(wishlistCollageKey('w-cand'));
    expect(preview.ownedKeys).toEqual([ownedCollageKey('top'), ownedCollageKey('pants')]);
    expect(preview.layoutMembers).toEqual([
      { garmentId: 'pants', layerRole: 'base', layerOrder: 6, bodyZone: 'lower' },
      { garmentId: 'top', layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
    ]);
    const candidateItem = preview.items[2]!;
    expect(candidateItem.candidate).toBe(candidate);
    expect(candidateItem.garment).toBeUndefined();
    expect(Object.keys(candidateItem).sort()).toEqual(['candidate', 'id']);
    expect(itemIds).toEqual(['top', 'pants', 'top', 'ghost']);
    expect(suggestion.itemIds).toEqual(['top', 'pants', 'top', 'ghost']);
    expect(suggestion.layoutMembers).toEqual(layoutSnapshot);

    const rejected = buildWishlistOutfitPreview(
      makeWishlist('w-rej', { status: 'rejected' }),
      makeSuggestion(['top']),
      mapOf(top),
    );
    expect(rejected.mode).toBe('owned-only');
    expect(rejected.candidateIndex).toBeNull();
    expect(rejected.scopeNote).toContain('不考虑');
  });

  it('keeps archived items to verified owned members with a clear scope', () => {
    const g1 = makeGarment('g1');
    const g2 = makeGarment('g2');
    const archived = makeWishlist('w-arch', { status: 'archived' });
    const preview = buildWishlistOutfitPreview(
      archived,
      makeSuggestion(
        ['g1', 'ghost', 'g1', 'g2'],
        [
          { garmentId: 'g2', layerRole: 'outer', layerOrder: 2, bodyZone: 'upper' },
          { garmentId: 'g1', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper' },
          { garmentId: 'ghost', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
        ],
      ),
      mapOf(g1, g2),
    );
    expect(preview.mode).toBe('owned-only');
    expect(preview.label).toBe(WISHLIST_OWNED_ONLY_LABEL);
    expect(preview.label).toContain('仅显示已核对的自有单品');
    expect(preview.scopeNote).toContain('归档');
    expect(preview.candidateIndex).toBeNull();
    expect(preview.candidateKey).toBeNull();
    expect(preview.candidateMissingImage).toBe(false);
    expect(preview.items.map((item) => item.id)).toEqual(['g1', 'g2']);
    expect(preview.items.every((item) => item.candidate === undefined && Boolean(item.garment))).toBe(true);
    expect(preview.ownedKeys).toEqual(['owned/g1', 'owned/g2']);
    expect(preview.layoutMembers).toEqual([
      { garmentId: 'g2', layerRole: 'outer', layerOrder: 2, bodyZone: 'upper' },
      { garmentId: 'g1', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper' },
    ]);

    const emptyPreview = buildWishlistOutfitPreview(
      archived,
      makeSuggestion(['ghost']),
      mapOf(g1),
    );
    expect(emptyPreview.items).toEqual([]);
    expect(emptyPreview.candidateIndex).toBeNull();
  });

  it('draws a converted garment once and never duplicates it as a candidate', () => {
    const converted = makeGarment('g-conv');
    const other = makeGarment('g-other');
    const purchased = makeWishlist('w-buy', {
      status: 'purchased',
      convertedGarmentId: 'g-conv',
    });
    const preview = buildWishlistOutfitPreview(
      purchased,
      makeSuggestion(['g-conv', 'g-other', 'g-conv']),
      mapOf(converted, other),
    );
    expect(preview.mode).toBe('owned-only');
    expect(preview.label).toBe(WISHLIST_OWNED_ONLY_LABEL);
    expect(preview.scopeNote).toContain('已转购');
    expect(preview.candidateIndex).toBeNull();
    expect(preview.items.map((item) => item.id)).toEqual(['g-conv', 'g-other']);
    expect(preview.items.filter((item) => item.id === 'g-conv')).toHaveLength(1);
    expect(preview.items[0]!.garment).toBe(converted);

    const inconsistent = makeWishlist('w-mixed', {
      status: 'interested',
      convertedGarmentId: 'g-conv',
    });
    const mixed = buildWishlistOutfitPreview(
      inconsistent,
      makeSuggestion(['g-conv', 'g-conv']),
      mapOf(converted),
    );
    expect(mixed.mode).toBe('owned-only');
    expect(mixed.candidateIndex).toBeNull();
    expect(mixed.scopeNote).toContain('已转购');
    expect(mixed.items.map((item) => item.id)).toEqual(['g-conv']);

    const purchasedNoConverted = buildWishlistOutfitPreview(
      makeWishlist('w-buy2', { status: 'purchased' }),
      makeSuggestion(['g-other']),
      mapOf(other),
    );
    expect(purchasedNoConverted.mode).toBe('owned-only');
    expect(purchasedNoConverted.candidateIndex).toBeNull();
    expect(purchasedNoConverted.scopeNote).toContain('已购');
  });

  it('keeps crossed wishlist and owned ids separate', () => {
    const shared = makeGarment('shared');
    const preview = buildWishlistOutfitPreview(
      makeWishlist('shared', { status: 'interested' }),
      makeSuggestion(['shared']),
      mapOf(shared),
    );
    expect(preview.mode).toBe('simulated');
    expect(preview.items).toHaveLength(2);
    expect(preview.items[0]!.id).toBe('shared');
    expect(preview.items[0]!.garment).toBe(shared);
    expect(preview.items[0]!.candidate).toBeUndefined();
    expect(preview.items[1]!.id).toBe('shared');
    expect(preview.items[1]!.candidate?.id).toBe('shared');
    expect(preview.items[1]!.garment).toBeUndefined();
    expect(preview.candidateIndex).toBe(1);
    expect(preview.candidateKey).toBe('wishlist/shared');
    expect(preview.ownedKeys).toEqual(['owned/shared']);
    expect(preview.candidateKey).not.toBe(preview.ownedKeys[0]);
    expect(resolveWishlistPreviewTarget(preview, 0)).toEqual({
      kind: 'owned',
      key: 'owned/shared',
      garmentId: 'shared',
    });
    expect(resolveWishlistPreviewTarget(preview, 1)).toEqual({
      kind: 'candidate',
      key: 'wishlist/shared',
      focus: 'product',
    });
    expect(resolveWishlistPreviewTarget(preview, 2)).toBeNull();
    expect(resolveWishlistPreviewTarget(preview, -1)).toBeNull();
  });

  it('does not drop owned members when layout metadata is invalid', () => {
    const g1 = makeGarment('g1');
    const g2 = makeGarment('g2');
    const preview = buildWishlistOutfitPreview(
      makeWishlist('w-own', { status: 'archived' }),
      makeSuggestion(
        ['g1', 'g1', 'g2', 'ghost'],
        [
          {
            garmentId: 'g1',
            layerRole: 'bad' as unknown as OutfitLayoutMember['layerRole'],
            layerOrder: 1,
          },
          { garmentId: 'ghost', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
          { garmentId: 'g2', layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
        ],
      ),
      mapOf(g1, g2),
    );
    expect(preview.items.map((item) => item.id)).toEqual(['g1', 'g2']);
    expect(preview.layoutMembers).toEqual([
      { garmentId: 'g2', layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
    ]);
  });

  it('reports a missing candidate image without fabricating an image or garment', () => {
    const g1 = makeGarment('g1');
    const noImageCandidate = makeWishlist('w-noimg', { images: [] });
    const preview = buildWishlistOutfitPreview(
      noImageCandidate,
      makeSuggestion(['g1']),
      mapOf(g1),
    );
    expect(preview.mode).toBe('simulated');
    expect(preview.candidateMissingImage).toBe(true);
    expect(hasUsableCollageImage(noImageCandidate)).toBe(false);
    expect(preview.items).toHaveLength(2);
    const candidateItem = preview.items[preview.candidateIndex!]!;
    expect(candidateItem.candidate).toBe(noImageCandidate);
    expect(candidateItem.garment).toBeUndefined();
    expect(candidateItem.candidate!.images).toEqual([]);
    expect(preview.items[0]!.garment).toBe(g1);

    const emptyUrls = makeWishlist('w-empty-url', {
      images: [{ ...makeImage('e'), thumbUrl: '', originalUrl: '' }],
    });
    expect(hasUsableCollageImage(emptyUrls)).toBe(false);
    expect(
      buildWishlistOutfitPreview(emptyUrls, makeSuggestion(['g1']), mapOf(g1))
        .candidateMissingImage,
    ).toBe(true);

    const noImageOwned = makeGarment('g-noimg', { images: [] });
    const ownedPreview = buildWishlistOutfitPreview(
      makeWishlist('w-ok'),
      makeSuggestion(['g-noimg']),
      mapOf(noImageOwned),
    );
    expect(hasUsableCollageImage(noImageOwned)).toBe(false);
    expect(ownedPreview.items[0]!.garment).toBe(noImageOwned);
    expect(ownedPreview.candidateMissingImage).toBe(false);
  });
});
