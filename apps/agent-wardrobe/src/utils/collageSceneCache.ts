/**
 * M4a shared analysis + scene-plan cache for JointOutfitCollage.
 *
 * Plain data only: no DOM images, no network, no persistence, no logging.
 * Keys are internal cache keys and must never be rendered into the DOM.
 */
import type { ImageForegroundBox, LayoutItem } from './collageLayout';
import type { ScenePlan } from './collageScene';
import type { CollageVariant } from './collageVariant';

export const COLLAGE_ANALYSIS_LIMIT = 128;
export const COLLAGE_PLAN_LIMIT = 64;
export const COLLAGE_PLAN_POLICY = 'joint-scene-v5:384x240:r52:m6';

// Bound both the entries and their variable payloads. The conservative charge
// includes the key in UTF-16, a reserve for object headers, and the exact
// typed-buffer length. Keep headroom within the 24 MiB total budget.
const MiB = 1024 * 1024;
class Lru<V> {
  private entries = new Map<string, { value: V; bytes: number }>();
  bytes = 0;
  constructor(private readonly countLimit: number, private readonly byteLimit: number) {}
  get size() { return this.entries.size; }
  read(key: string): V | undefined {
    const record = this.entries.get(key);
    if (!record) return undefined;
    this.entries.delete(key);
    this.entries.set(key, record);
    return record.value;
  }
  write(key: string, value: V, payload: number) {
    const prev = this.entries.get(key);
    if (prev) {
      this.bytes -= prev.bytes;
      this.entries.delete(key);
    }
    const bytes = 2 * key.length + 2048 + payload;
    if (bytes > this.byteLimit) return;
    while (this.entries.size >= this.countLimit || this.bytes + bytes > this.byteLimit) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.bytes -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, bytes });
    this.bytes += bytes;
  }
  clear() {
    this.entries.clear();
    this.bytes = 0;
  }
}

export type CollageResourceKind = 'owned' | 'wishlist';
export type CollageAnalysisResult = CollageVariant;

/** Deterministic serialization used for cache keys (object key order ignored). */
export function stableSerialize(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    if (typeof value === 'bigint') return value.toString();
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (ArrayBuffer.isView(value)) {
    return `[${Array.from(value as unknown as ArrayLike<number>).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
}

// ---------------------------------------------------------------------------
// Authorized image analysis: in-flight sharing + bounded LRU of plain results
// ---------------------------------------------------------------------------

export interface AnalysisCacheInput {
  /** Authorization domain (account / grant scope). */
  scope: string;
  kind: CollageResourceKind;
  id: string;
  assetId?: string;
  /** Size variant of the authorized URL (e.g. thumbnail / original). */
  variant?: string;
  url: string;
  expiresAt?: string;
  version?: string;
  crop?: string;
  bag?: boolean;
}

export function analysisCacheKey(input: AnalysisCacheInput): string {
  return JSON.stringify([
    'collage-analysis-v2',
    input.scope,
    input.kind,
    input.id,
    input.assetId ?? '',
    input.variant ?? '',
    input.url,
    input.expiresAt ?? '',
    input.version ?? '',
    input.crop ?? '',
    input.bag ? 1 : 0,
  ]);
}

interface InflightAnalysis {
  epoch: number;
  forgotten?: boolean;
  promise: Promise<CollageAnalysisResult | null>;
}

const analysisCache = new Lru<CollageAnalysisResult>(COLLAGE_ANALYSIS_LIMIT, 8 * MiB);
const inflightAnalysis = new Map<string, InflightAnalysis>();
let cacheEpoch = 0;

/** Read a cached analysis result and mark it most recently used. */
export function readCachedAnalysis(key: string): CollageAnalysisResult | undefined {
  return analysisCache.read(key);
}

export function writeCachedAnalysis(key: string, result: CollageAnalysisResult): void {
  const data = result.mask?.data;
  const bytes = ArrayBuffer.isView(data) ? data.byteLength : 8 * (data?.length ?? 0);
  analysisCache.write(key, result, bytes);
}

export function analysisCacheSize(): number {
  return analysisCache.size;
}

export function pendingAnalysisCount(): number {
  return inflightAnalysis.size;
}

/**
 * Remove a pending in-flight entry so a manual retry can start a fresh decode.
 * Existing waiters still receive the old promise; nothing is written to cache.
 */
export function forgetPendingAnalysis(key: string): void {
  const entry = inflightAnalysis.get(key);
  if (entry) entry.forgotten = true;
  inflightAnalysis.delete(key);
}

/**
 * Share one in-flight decode per key within the same authorization epoch and
 * store the result in the bounded LRU only when the caller is still current.
 */
export function loadSharedAnalysis(
  key: string,
  loader: (active: () => boolean) => Promise<CollageAnalysisResult | null> | CollageAnalysisResult | null,
  options: { isCurrent?: () => boolean } = {},
): Promise<CollageAnalysisResult | null> {
  const cached = readCachedAnalysis(key);
  if (cached) return Promise.resolve(cached);
  const epoch = cacheEpoch;
  let entry = inflightAnalysis.get(key);
  if (!entry || entry.epoch !== epoch) {
    let promise: Promise<CollageAnalysisResult | null>;
    try {
      promise = Promise.resolve(loader(() => epoch === cacheEpoch)).then(
        (value) => value ?? null,
        () => null,
      );
    } catch {
      promise = Promise.resolve(null);
    }
    const created: InflightAnalysis = { epoch, promise };
    inflightAnalysis.set(key, created);
    void promise.then(() => {
      if (inflightAnalysis.get(key) === created) inflightAnalysis.delete(key);
    });
    entry = created;
  }
  return entry.promise.then((result) => {
    if (result && !entry.forgotten && epoch === cacheEpoch && (options.isCurrent ? options.isCurrent() : true)) {
      writeCachedAnalysis(key, result);
    }
    return result;
  });
}

// ---------------------------------------------------------------------------
// Layout plan reuse: normalized key over all scale evidence + 64-entry LRU
// ---------------------------------------------------------------------------

function boxSignature(box?: ImageForegroundBox): unknown {
  return box ? [box.x, box.y, box.w, box.h, box.fillRatio ?? null] : null;
}

function maskSignature(mask?: LayoutItem['alphaMask']): unknown {
  if (!mask) return null;
  // Exact encoding (not a hash). A 64 × 64 binary mask needs just 512
  // characters. Keep a separate representation for legacy weighted masks.
  const bytes = mask.data;
  let bits = '';
  for (let i = 0; i < bytes.length; i += 8) {
    let octet = 0;
    for (let j = i; j < Math.min(i + 8, bytes.length); j++) {
      const n = bytes[j]!;
      if (n !== 0 && n !== 1) return [mask.size, 'weighted', bytes, boxSignature(mask.box)];
      octet = octet * 2 + n;
    }
    bits += String.fromCharCode(0x100 + octet);
  }
  return [mask.size, bytes.length, bits, boxSignature(mask.box)];
}

/** Canonical solver-relevant signature of one layout item (theme/DPR free). */
export function sceneItemSignature(item: LayoutItem): string {
  return stableSerialize({
    id: item.id ?? null,
    category: item.category ?? null,
    subcategory: item.subcategory ?? null,
    name: item.name ?? null,
    notes: item.notes ?? null,
    measurements: item.measurements ?? null,
    warmth: item.warmth ?? null,
    layerRole: item.layerRole ?? null,
    layerOrder: item.layerOrder ?? null,
    bodyZone: item.bodyZone ?? null,
    foregroundBox: boxSignature(item.foregroundBox),
    bodyBox: boxSignature(item.bodyBox),
    imageWidth: item.imageWidth ?? null,
    imageHeight: item.imageHeight ?? null,
    width: item.width ?? null,
    height: item.height ?? null,
    hasImage: item.hasImage ?? null,
    alphaMask: maskSignature(item.alphaMask),
  });
}

function sceneItemIdentity(item: LayoutItem): string {
  const id = typeof item.id === 'string' ? item.id : '';
  return id.length > 0 ? `id:${id}` : `sig:${sceneItemSignature(item)}`;
}

export interface CanonicalSceneInput<T extends LayoutItem = LayoutItem> {
  policy: string;
  key: string;
  /** Items in canonical (identity-sorted) order, ready for the solver. */
  items: T[];
  /** canonical index -> caller's current item index. */
  sourceIndices: number[];
  /** Stable identity per canonical index. */
  identities: string[];
}

/**
 * Normalize solver input so callers with the same evidence in a different
 * order share one plan key. Input order never participates in the key.
 */
export function canonicalSceneInput<T extends LayoutItem>(
  items: readonly T[],
  policy: string = COLLAGE_PLAN_POLICY,
): CanonicalSceneInput<T> {
  const rows = items.map((item, sourceIndex) => ({
    item,
    sourceIndex,
    identity: sceneItemIdentity(item),
    signature: sceneItemSignature(item),
  }));
  rows.sort((a, b) => {
    if (a.identity !== b.identity) return a.identity < b.identity ? -1 : 1;
    if (a.signature !== b.signature) return a.signature < b.signature ? -1 : 1;
    return a.sourceIndex - b.sourceIndex;
  });
  const key = stableSerialize([policy, rows.map((row) => row.signature)]);
  return {
    policy,
    key,
    items: rows.map((row) => row.item),
    sourceIndices: rows.map((row) => row.sourceIndex),
    identities: rows.map((row) => row.identity),
  };
}

/** Map a canonical-order plan back onto the caller's current item indices. */
export function rebaseScenePlan(plan: ScenePlan, sourceIndices: readonly number[]): ScenePlan {
  const mapIndex = (index: number): number => sourceIndices[index] ?? index;
  return {
    ...plan,
    boards: plan.boards.map((board) => ({
      topology: board.topology,
      placements: board.placements.map((placement) => ({
        ...placement,
        itemIndex: mapIndex(placement.itemIndex),
      })),
    })),
    omissions: plan.omissions.map(mapIndex),
  };
}

const scenePlanCache = new Lru<ScenePlan>(COLLAGE_PLAN_LIMIT, 12 * MiB);

export function collageCacheFootprint() {
  return { analyses: analysisCache.size, plans: scenePlanCache.size,
    chargedBytes: analysisCache.bytes + scenePlanCache.bytes };
}

/** Read a canonical-order plan and mark it most recently used. */
export function readCachedScenePlan(key: string): ScenePlan | undefined {
  return scenePlanCache.read(key);
}

export function writeCachedScenePlan(key: string, plan: ScenePlan): void {
  scenePlanCache.write(key, plan, JSON.stringify(plan).length * 4);
}

export function scenePlanCacheSize(): number {
  return scenePlanCache.size;
}

/**
 * Reuse a cached plan for the same normalized evidence or solve once.
 * Returned plans always use the caller's current item indices.
 */
export function resolveScenePlan(
  input: CanonicalSceneInput,
  solver: (items: readonly LayoutItem[]) => ScenePlan,
): ScenePlan {
  const cached = readCachedScenePlan(input.key);
  if (cached) return rebaseScenePlan(cached, input.sourceIndices);
  const solved = solver(input.items);
  writeCachedScenePlan(input.key, solved);
  return rebaseScenePlan(solved, input.sourceIndices);
}

/** Clear all analysis results, pending loads and layout plans (logout/revoke). */
export function clearCollageCache(): void {
  cacheEpoch += 1;
  analysisCache.clear();
  inflightAnalysis.clear();
  scenePlanCache.clear();
}
