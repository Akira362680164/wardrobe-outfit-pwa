import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayoutItem } from './collageLayout';
import type { ScenePlan } from './collageScene';
import {
  analysisCacheKey,
  analysisCacheSize,
  canonicalSceneInput,
  clearCollageCache,
  collageCacheFootprint,
  COLLAGE_ANALYSIS_LIMIT,
  COLLAGE_PLAN_LIMIT,
  forgetPendingAnalysis,
  loadSharedAnalysis,
  pendingAnalysisCount,
  readCachedAnalysis,
  readCachedScenePlan,
  resolveScenePlan,
  sceneItemSignature,
  scenePlanCacheSize,
  writeCachedAnalysis,
  writeCachedScenePlan,
  type AnalysisCacheInput,
  type CollageAnalysisResult,
} from './collageSceneCache';

const BOX = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

const BASE_INPUT: AnalysisCacheInput = {
  scope: 'scope-a',
  kind: 'owned',
  id: 'item-1',
  assetId: 'asset-1',
  variant: 'thumbnail',
  url: 'https://example.test/a.jpg',
  expiresAt: '2026-01-01T00:00:00Z',
  version: '1|2026-01-01T00:00:00Z',
  crop: '0.1,0.1,0.8,0.8,',
  bag: false,
};

function analysisResult(width = 100, height = 80, quality: CollageAnalysisResult['quality'] = 'ok'): CollageAnalysisResult {
  if (quality !== 'ok') return { width, height, quality, foregroundBox: BOX };
  return {
    width,
    height,
    quality: 'ok',
    foregroundBox: BOX,
    bodyBox: { x: 0.2, y: 0.2, w: 0.6, h: 0.5 },
    mask: { size: 2, data: new Uint8Array([1, 0, 0, 1]), box: BOX },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function layoutItem(id: string, extra: Partial<LayoutItem> = {}): LayoutItem {
  return {
    id,
    category: 'tops',
    subcategory: 't_shirt',
    name: `合成-${id}`,
    foregroundBox: BOX,
    imageWidth: 200,
    imageHeight: 300,
    hasImage: true,
    alphaMask: { size: 2, data: new Uint8Array([1, 1, 0, 1]), box: BOX },
    ...extra,
  };
}

function planFor(items: readonly LayoutItem[], omit: number[] = []): ScenePlan {
  return {
    state: 'ready',
    scale: 0.9,
    boards: [
      {
        topology: 'stack',
        placements: items.flatMap((_, index) =>
          omit.includes(index)
            ? []
            : [
                {
                  itemIndex: index,
                  slotIndex: index,
                  x: 5 + index * 7,
                  y: 10 + index * 3,
                  w: 25,
                  h: 40 - index,
                  rot: index % 2 === 1 ? 1.5 : -1.5,
                  z: index + 1,
                  role: 'top' as const,
                  emphasis: 'secondary' as const,
                },
              ],
        ),
      },
    ],
    omissions: [...omit],
    reasons: [],
    audit: {
      initialCandidates: 0,
      coarseEvals: 0,
      fineEvals: 0,
      boards: 1,
      imagedItems: items.length - omit.length,
      scaleKind: 'ordinary',
      chosenCandidate: 0,
      estimatedMasks: [],
      score: 0,
      scoreComponents: {
        groupGap: 0,
        groupOverlap: 0,
        keyRegion: 0,
        whitespace: 0,
        visualWeight: 0,
        scale: 0,
        stability: 0,
        visibilityMargin: 0,
        total: 0,
      },
      failures: [],
      boardAudits: [],
    },
  };
}

beforeEach(() => {
  clearCollageCache();
});

afterEach(() => {
  clearCollageCache();
});

describe('authorized analysis cache', () => {
  it('keys sharing by scope, resource type, id, asset, variant, URL, expiry, version, crop and bag', () => {
    const base = analysisCacheKey(BASE_INPUT);
    expect(analysisCacheKey({ ...BASE_INPUT })).toBe(base);
    const mutations: Array<Partial<AnalysisCacheInput>> = [
      { scope: 'scope-b' },
      { kind: 'wishlist' },
      { id: 'item-2' },
      { assetId: 'asset-2' },
      { variant: 'original' },
      { url: 'https://example.test/b.jpg' },
      { expiresAt: '2026-01-02T00:00:00Z' },
      { version: '2|2026-01-02T00:00:00Z' },
      { crop: '0,0,1,1,' },
      { bag: true },
    ];
    for (const patch of mutations) {
      expect(analysisCacheKey({ ...BASE_INPUT, ...patch })).not.toBe(base);
    }
  });

  it('shares one in-flight analysis per key and reuses the stored plain result', async () => {
    const key = analysisCacheKey(BASE_INPUT);
    const pending = deferred<CollageAnalysisResult | null>();
    const loader = vi.fn(() => pending.promise);
    const first = loadSharedAnalysis(key, loader);
    const second = loadSharedAnalysis(key, loader);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(pendingAnalysisCount()).toBe(1);
    expect(analysisCacheSize()).toBe(0);

    const value = analysisResult();
    pending.resolve(value);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(value);
    expect(b).toBe(value);
    expect(pendingAnalysisCount()).toBe(0);
    expect(analysisCacheSize()).toBe(1);
    expect(readCachedAnalysis(key)).toBe(value);

    await expect(loadSharedAnalysis(key, loader)).resolves.toBe(value);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('never caches failures or stale callers and allows a clean retry', async () => {
    const key = analysisCacheKey({ ...BASE_INPUT, id: 'fail' });
    await expect(loadSharedAnalysis(key, async () => null)).resolves.toBeNull();
    expect(readCachedAnalysis(key)).toBeUndefined();
    expect(analysisCacheSize()).toBe(0);
    expect(pendingAnalysisCount()).toBe(0);

    const rejected = deferred<CollageAnalysisResult | null>();
    const rejecting = loadSharedAnalysis(key, () => rejected.promise);
    rejected.reject(new Error('synthetic failure'));
    await expect(rejecting).resolves.toBeNull();
    expect(readCachedAnalysis(key)).toBeUndefined();
    expect(pendingAnalysisCount()).toBe(0);

    const good = analysisResult(120, 90);
    const loader = vi.fn(async () => good);
    await expect(loadSharedAnalysis(key, loader)).resolves.toBe(good);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(readCachedAnalysis(key)).toBe(good);

    const staleKey = analysisCacheKey({ ...BASE_INPUT, id: 'stale' });
    const stale = analysisResult(10, 20);
    await expect(
      loadSharedAnalysis(staleKey, async () => stale, { isCurrent: () => false }),
    ).resolves.toBe(stale);
    expect(readCachedAnalysis(staleKey)).toBeUndefined();
    expect(analysisCacheSize()).toBe(1);
  });

  it('evicts the least recently used result beyond 128 entries', () => {
    for (let i = 0; i < COLLAGE_ANALYSIS_LIMIT; i += 1) {
      writeCachedAnalysis(analysisCacheKey({ ...BASE_INPUT, id: `id-${i}` }), analysisResult(i + 1, 10));
    }
    expect(analysisCacheSize()).toBe(COLLAGE_ANALYSIS_LIMIT);
    const firstKey = analysisCacheKey({ ...BASE_INPUT, id: 'id-0' });
    const secondKey = analysisCacheKey({ ...BASE_INPUT, id: 'id-1' });
    expect(readCachedAnalysis(firstKey)?.width).toBe(1); // refresh id-0
    const extraKey = analysisCacheKey({ ...BASE_INPUT, id: 'extra' });
    writeCachedAnalysis(extraKey, analysisResult(999, 10));
    expect(analysisCacheSize()).toBe(COLLAGE_ANALYSIS_LIMIT);
    expect(readCachedAnalysis(firstKey)?.width).toBe(1);
    expect(readCachedAnalysis(secondKey)).toBeUndefined();
    expect(readCachedAnalysis(extraKey)?.width).toBe(999);
  });

  it('clearCollageCache blocks pre-clear in-flight commits and starts a fresh epoch', async () => {
    const key = analysisCacheKey({ ...BASE_INPUT, id: 'pending' });
    const oldPending = deferred<CollageAnalysisResult | null>();
    const oldLoad = loadSharedAnalysis(key, () => oldPending.promise);
    writeCachedAnalysis(analysisCacheKey({ ...BASE_INPUT, id: 'cached' }), analysisResult());
    expect(analysisCacheSize()).toBe(1);
    expect(pendingAnalysisCount()).toBe(1);

    clearCollageCache();
    expect(analysisCacheSize()).toBe(0);
    expect(pendingAnalysisCount()).toBe(0);
    expect(scenePlanCacheSize()).toBe(0);

    const freshPending = deferred<CollageAnalysisResult | null>();
    const freshLoader = vi.fn(() => freshPending.promise);
    const newLoad = loadSharedAnalysis(key, freshLoader);
    expect(freshLoader).toHaveBeenCalledTimes(1);
    expect(pendingAnalysisCount()).toBe(1);

    const oldValue = analysisResult(111, 222);
    oldPending.resolve(oldValue);
    await expect(oldLoad).resolves.toBe(oldValue);
    expect(readCachedAnalysis(key)).toBeUndefined();
    expect(pendingAnalysisCount()).toBe(1);

    const fresh = analysisResult(321, 123);
    freshPending.resolve(fresh);
    await expect(newLoad).resolves.toBe(fresh);
    expect(readCachedAnalysis(key)).toBe(fresh);
    expect(analysisCacheSize()).toBe(1);
    expect(pendingAnalysisCount()).toBe(0);
  });

  it('forgets a stalled in-flight decode so a retry can start a fresh load', async () => {
    const key = analysisCacheKey({ ...BASE_INPUT, id: 'retry' });
    const oldPending = deferred<CollageAnalysisResult | null>();
    let oldCurrent = true;
    const oldLoad = loadSharedAnalysis(key, () => oldPending.promise, { isCurrent: () => oldCurrent });
    expect(pendingAnalysisCount()).toBe(1);

    forgetPendingAnalysis(key);
    expect(pendingAnalysisCount()).toBe(0);
    oldCurrent = false;

    const fresh = analysisResult(55, 44);
    const freshPending = deferred<CollageAnalysisResult | null>();
    const freshLoader = vi.fn(() => freshPending.promise);
    const newLoad = loadSharedAnalysis(key, freshLoader);
    expect(freshLoader).toHaveBeenCalledTimes(1);
    expect(pendingAnalysisCount()).toBe(1);

    const stale = analysisResult(1, 2);
    oldPending.resolve(stale);
    await expect(oldLoad).resolves.toBe(stale);
    expect(readCachedAnalysis(key)).toBeUndefined();
    expect(pendingAnalysisCount()).toBe(1);

    freshPending.resolve(fresh);
    await expect(newLoad).resolves.toBe(fresh);
    expect(readCachedAnalysis(key)).toBe(fresh);
    expect(analysisCacheSize()).toBe(1);
    expect(pendingAnalysisCount()).toBe(0);
  });
});

describe('normalized scene plan cache', () => {
  it('normalizes keys over all solver evidence, ignoring order and object-key order', () => {
    const a = layoutItem('a');
    const b = layoutItem('b', { layerOrder: 2, layerRole: 'mid', bodyZone: 'upper' });
    const forward = canonicalSceneInput([a, b]);
    const reversed = canonicalSceneInput([b, a]);
    expect(forward.key).toBe(reversed.key);
    expect(forward.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(reversed.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(reversed.sourceIndices).toEqual([1, 0]);
    expect(reversed.identities).toEqual(['id:a', 'id:b']);

    const variants: Array<Partial<LayoutItem>> = [
      { category: 'pants' },
      { subcategory: 'shirt' },
      { name: '另一个' },
      { notes: '侧拍' },
      {
        measurements: {
          source: { kind: 'owner_measured' },
          dimensionsCm: { garmentLength: 70 },
        },
      },
      { warmth: 3 },
      { layerRole: 'shell' },
      { layerOrder: 1 },
      { bodyZone: 'lower' },
      { foregroundBox: { x: 0.2, y: 0.1, w: 0.7, h: 0.8 } },
      { bodyBox: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } },
      { imageWidth: 400 },
      { imageHeight: 500 },
      { width: 200 },
      { height: 300 },
      { hasImage: false },
      { alphaMask: { size: 2, data: new Uint8Array([1, 0, 1, 1]), box: BOX } },
      { alphaMask: { size: 2, data: new Uint8Array([1, 1, 0, 1]), box: { x: 0.2, y: 0.1, w: 0.7, h: 0.8 } } },
    ];
    for (const patch of variants) {
      const changed = canonicalSceneInput([{ ...a, ...patch }, b]);
      expect(changed.key).not.toBe(forward.key);
    }

    expect(canonicalSceneInput([a, b], 'joint-scene-v2').key).not.toBe(forward.key);
    const left = layoutItem('m', {
      measurements: {
        source: { kind: 'owner_measured' },
        dimensionsCm: { chestCircumference: 90, waistCircumference: 70 },
      },
    });
    const right = layoutItem('m', {
      measurements: {
        source: { kind: 'owner_measured' },
        dimensionsCm: { waistCircumference: 70, chestCircumference: 90 },
      },
    });
    expect(sceneItemSignature(left)).toBe(sceneItemSignature(right));
  });

  it('reuses a cached plan for reordered callers and rebinds itemIndex and omissions by identity', () => {
    const a = layoutItem('a');
    const b = layoutItem('b', { hasImage: false });
    const c = layoutItem('c', { category: 'pants', subcategory: 'jeans' });
    const solver = vi.fn((items: readonly LayoutItem[]) =>
      planFor(items, items.flatMap((item, index) => (item.hasImage === false ? [index] : []))),
    );

    const first = resolveScenePlan(canonicalSceneInput([a, b, c]), solver);
    expect(solver).toHaveBeenCalledTimes(1);
    expect(solver.mock.calls[0]![0].map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(solver.mock.calls[0]![0][0]!.alphaMask?.box).toEqual(BOX);
    expect(scenePlanCacheSize()).toBe(1);
    expect(first.omissions).toEqual([1]);
    const firstByIndex = new Map(first.boards[0]!.placements.map((p) => [p.itemIndex, p]));
    expect([...firstByIndex.keys()].sort((x, y) => x - y)).toEqual([0, 2]);
    expect(firstByIndex.get(0)!.x).toBe(5);
    expect(firstByIndex.get(2)!.x).toBe(19);

    // Caller order c, a, b -> c@0, a@1, b(missing)@2.
    const second = resolveScenePlan(canonicalSceneInput([c, a, b]), solver);
    expect(solver).toHaveBeenCalledTimes(1);
    expect(second.omissions).toEqual([2]);
    const secondByIndex = new Map(second.boards[0]!.placements.map((p) => [p.itemIndex, p]));
    expect([...secondByIndex.keys()].sort((x, y) => x - y)).toEqual([0, 1]);
    expect(secondByIndex.get(0)!.x).toBe(19); // item c
    expect(secondByIndex.get(1)!.x).toBe(5); // item a
    expect(secondByIndex.get(1)!.role).toBe('top');
    expect(second.boards[0]!.topology).toBe('stack');
    expect(second.scale).toBe(0.9);

    // Returned plans are copies: mutating them cannot poison the cached plan.
    first.omissions.push(99);
    first.boards[0]!.placements.length = 0;
    const third = resolveScenePlan(canonicalSceneInput([c, a, b]), solver);
    expect(third.omissions).toEqual([2]);
    expect(third.boards[0]!.placements).toHaveLength(2);
  });

  it('evicts the least recently used plan beyond 64 entries and clears with clearCollageCache', () => {
    for (let i = 0; i < COLLAGE_PLAN_LIMIT; i += 1) {
      resolveScenePlan(canonicalSceneInput([layoutItem(`item-${i}`)]), (items) => planFor(items));
    }
    expect(scenePlanCacheSize()).toBe(COLLAGE_PLAN_LIMIT);
    const firstKey = canonicalSceneInput([layoutItem('item-0')]).key;
    const secondKey = canonicalSceneInput([layoutItem('item-1')]).key;
    expect(readCachedScenePlan(firstKey)).toBeDefined();
    readCachedScenePlan(firstKey); // refresh item-0
    const extraInput = canonicalSceneInput([layoutItem('extra')]);
    resolveScenePlan(extraInput, (items) => planFor(items));
    expect(scenePlanCacheSize()).toBe(COLLAGE_PLAN_LIMIT);
    expect(readCachedScenePlan(firstKey)).toBeDefined();
    expect(readCachedScenePlan(secondKey)).toBeUndefined();

    clearCollageCache();
    expect(scenePlanCacheSize()).toBe(0);
  });
});

describe('byte bounds and exact binary keys', () => {
  it('keeps payloads within budget even for large input keys', () => {
    clearCollageCache();
    const key = 'a'.repeat(160_000);
    for (let i = 0; i < 70; i++) {
      writeCachedAnalysis(key + i, analysisResult(32, 40));
      writeCachedScenePlan(key + i, planFor([]));
    }
    const stats = collageCacheFootprint();
    expect(stats.chargedBytes).toBeLessThanOrEqual(20 * 1024 * 1024);
    expect(stats.analyses).toBeLessThan(70);
    expect(stats.plans).toBeLessThan(64);
    expect(readCachedAnalysis(key + 69)).toBeDefined();
    expect(readCachedScenePlan(key + 69)).toBeDefined();
    clearCollageCache();
    expect(collageCacheFootprint().chargedBytes).toBe(0);
  });
  it('never aliases a one-bit change or an older weighted mask', () => {
    const data = new Uint8Array(4096);
    const item = layoutItem('pixel', {alphaMask: {size: 64, data}});
    const a = sceneItemSignature(item);
    data[4095] = 1;
    const b = sceneItemSignature(item);
    data[4095] = 255;
    expect(new Set([a, b, sceneItemSignature(item)]).size).toBe(3);
  });
});
