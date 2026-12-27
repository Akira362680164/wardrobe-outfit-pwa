import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Garment,
  ImageForegroundBox,
  ImageRef,
  OutfitLayoutMember,
  WishlistItem,
} from '../contract';
import type { CollageRole, LayoutItem } from '../utils/collageLayout';
import { pickPrimaryImage } from '../utils/collageLayout';
import { roleForCategory } from '../utils/collageRoles';
import type { ScenePlan } from '../utils/collageScene';
import { requestScenePlan } from '../utils/collageSchedule';
import { readTiledCollageVariant, type CollageVariant } from '../utils/collageVariant';
import {
  analysisCacheKey,
  canonicalSceneInput,
  loadSharedAnalysis,
  COLLAGE_PLAN_POLICY,
  stableSerialize,
} from '../utils/collageSceneCache';

export const COLLAGE_DECODE_CONCURRENCY = 4;
export const COLLAGE_LOAD_TIMEOUT_MS = 5000;

export interface JointCollageItem {
  id: string;
  garment?: Garment;
  candidate?: WishlistItem;
}

export type CollageSceneState = 'empty' | 'pending' | 'restricted' | 'ready' | 'degraded';

export interface JointMemberView {
  index: number;
  id: string;
  internalKey: string;
  kind: 'owned' | 'wishlist';
  name: string;
  src: string;
  role: CollageRole;
  /** This mount owns the decoded node. It is never stored in a cache. */
  image?: HTMLImageElement;
  foreground?: ImageForegroundBox;
  /** No drawable image (absent, failed, timed out or fully transparent). */
  missing: boolean;
  /** Real image shown, but its alpha silhouette could not be verified. */
  degradedAlpha: boolean;
  boardIndex: number | null;
}

export interface JointCollageScene {
  state: CollageSceneState;
  plan: ScenePlan | null;
  members: readonly JointMemberView[];
  missingCount: number;
  failedCount: number;
  timedOut: boolean;
  alphaDegraded: boolean;
  canRetry: boolean;
  retry: () => void;
}

interface JointEntry {
  index: number;
  id: string;
  internalKey: string;
  kind: 'owned' | 'wishlist';
  name: string;
  category?: string;
  src: string;
  bag: boolean;
  analysisKey: string;
  planVersion: string;
  base: LayoutItem;
  role: CollageRole;
}

interface SceneSnapshot {
  signature: string;
  attempt: number;
  state: 'pending' | 'ready' | 'degraded';
  plan: ScenePlan | null;
  members: JointMemberView[];
  missingCount: number;
  failedCount: number;
  timedOut: boolean;
  alphaDegraded: boolean;
  canRetry: boolean;
}

function boxSignature(box?: ImageForegroundBox): unknown {
  return box ? [box.x, box.y, box.w, box.h, box.fillRatio ?? null] : null;
}

function cropKey(box?: ImageForegroundBox): string {
  return box ? `${box.x},${box.y},${box.w},${box.h},${box.fillRatio ?? ''}` : '';
}

function imageSignature(images?: readonly ImageRef[]): unknown {
  return (images ?? []).map((image) => [
    image.assetId,
    image.isPrimary ? 1 : 0,
    image.thumbUrl,
    image.originalUrl,
    image.expiresAt,
    image.thumbVariant ?? '',
    image.width ?? null,
    image.height ?? null,
    boxSignature(image.foregroundBox),
  ]);
}

/** Everything that can change loading, layout or displayed content. */
function requestSignature(
  items: readonly JointCollageItem[],
  layoutMembers: readonly OutfitLayoutMember[] | undefined,
  scope: string,
): string {
  return stableSerialize({
    scope,
    items: items.map((item) => {
      if (item.garment) {
        const g = item.garment;
        return [
          'owned', item.id, g.id, g.revision, g.updatedAt, g.name, g.category, g.subcategory ?? '',
          g.notes ?? '', g.warmth ?? null, g.measurements ?? null, imageSignature(g.images),
        ];
      }
      if (item.candidate) {
        const c = item.candidate;
        return [
          'wishlist', item.id, c.id, c.revision, c.updatedAt, c.name, c.category, c.subcategory ?? '',
          imageSignature(c.images),
        ];
      }
      return ['none', item.id];
    }),
    members: (layoutMembers ?? []).map((member) => [
      member.garmentId,
      member.layerRole ?? '',
      member.layerOrder ?? null,
      member.bodyZone ?? '',
    ]),
  });
}

function buildJointEntries(
  items: readonly JointCollageItem[],
  layoutMembers: readonly OutfitLayoutMember[] | undefined,
  scope: string,
): JointEntry[] {
  const memberById = new Map<string, OutfitLayoutMember>();
  for (const member of layoutMembers ?? []) memberById.set(member.garmentId, member);
  return items.map((item, index) => {
    const kind: 'owned' | 'wishlist' = !item.garment && item.candidate ? 'wishlist' : 'owned';
    const internalKey = `${kind}/${item.id}`;
    const resource = item.garment ?? item.candidate;
    const image = resource ? pickPrimaryImage(resource.images) : null;
    const src = image ? image.thumbUrl || image.originalUrl || '' : '';
    // layoutMembers only ever apply to owned garments.
    const member = kind === 'owned' ? memberById.get(item.id) : undefined;
    const name = (resource?.name ?? '').trim() || '单品';
    const category = resource?.category;
    const subcategory = resource?.subcategory;
    const role = roleForCategory(category, subcategory);
    const bag = role === 'bag' || member?.bodyZone === 'bag';
    // Wishlist candidates expose only name/category/image (no invented sizes,
    // measurements or layer metadata); explicit layoutMembers never match them.
    const base: LayoutItem = {
      id: internalKey,
      category,
      subcategory,
      name,
      ...(kind === 'owned' && item.garment
        ? {
            notes: item.garment.notes,
            measurements: item.garment.measurements,
            warmth: item.garment.warmth,
          }
        : {}),
      ...(member
        ? { layerRole: member.layerRole, layerOrder: member.layerOrder, bodyZone: member.bodyZone }
        : {}),
    };
    const version = resource ? `${resource.revision ?? ''}|${resource.updatedAt ?? ''}` : '';
    const key = analysisCacheKey({
      scope,
      kind,
      id: item.id,
      assetId: image?.assetId,
      variant: image?.thumbVariant,
      url: src,
      expiresAt: image?.expiresAt,
      version,
      crop: cropKey(image?.foregroundBox),
      bag,
    });
    return {
      index,
      id: item.id,
      internalKey,
      kind,
      name,
      category,
      src,
      bag,
      analysisKey: key,
      planVersion: stableSerialize([internalKey, image?.assetId, image?.thumbVariant, version]),
      base,
      role,
    };
  });
}

// The limit applies to the whole page. A list of 30 cards does not get
// thirty independent pools. Aborted waiters release their place immediately.
let activeDecodes = 0;
const waiters = new Set<() => void>();
function decodeWhenAvailable(src: string, signal: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const cancel = () => { waiters.delete(begin); resolve(null); };
    const begin = () => {
      waiters.delete(begin);
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) return resolve(null);
      activeDecodes++;
      void decodeCollageImage(src, signal).catch(() => null).then(image => {
        resolve(image);
        activeDecodes--;
        waiters.values().next().value?.();
      });
    };
    if (signal.aborted) return resolve(null);
    if (activeDecodes < COLLAGE_DECODE_CONCURRENCY) return begin();
    signal.addEventListener('abort', cancel, { once: true });
    waiters.add(begin);
  });
}

/** Load only the chosen variant and reuse that actual node on the board. */
function decodeCollageImage(src: string, signal: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const finish = (value: HTMLImageElement | null) => {
      signal.removeEventListener('abort', abort);
      img.onload = null;
      img.onerror = null;
      resolve(value);
    };
    const abort = () => {
      finish(null);
      img.removeAttribute('src');
    };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    img.className = 'outfit-collage__image';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.onload = () => finish(img.naturalWidth && img.naturalHeight ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

interface BuiltItems {
  layoutItems: LayoutItem[];
  usable: boolean[];
  degraded: boolean[];
}

function buildLayoutItems(
  entries: readonly JointEntry[],
  results: ReadonlyMap<string, CollageVariant | null>,
): BuiltItems {
  const layoutItems: LayoutItem[] = [];
  const usable: boolean[] = [];
  const degraded: boolean[] = [];
  for (const entry of entries) {
    const result = entry.src ? results.get(entry.analysisKey) ?? null : null;
    const hasImage = result !== null && result.quality !== 'empty';
    const masked = result !== null && result.quality === 'ok' && Boolean(result.mask);
    const item: LayoutItem = { ...entry.base, hasImage };
    if (hasImage && result) {
      // Only dimensions read from the decoded image itself are trusted.
      if (Number.isFinite(result.width) && result.width > 0 && Number.isFinite(result.height) && result.height > 0) {
        item.imageWidth = result.width;
        item.imageHeight = result.height;
      }
      // External foreground geometry is never used; opaque/translucent variants
      // still carry a box derived from the decoded pixels.
      if (result.quality !== 'unreadable' && result.quality !== 'oversized' && result.foregroundBox) {
        item.foregroundBox = result.foregroundBox;
      }
      if (entry.bag && result.bodyBox) item.bodyBox = result.bodyBox;
      const mask = result.mask;
      if (masked && mask) {
        // Keep the decoded mask's own box; never strip or re-derive it.
        item.alphaMask = { ...mask, box: mask.box };
      }
    }
    layoutItems.push(item);
    usable.push(hasImage);
    degraded.push(hasImage && !masked);
  }
  return { layoutItems, usable, degraded };
}

/**
 * Load, analyze and solve one scene generation. Callbacks and parent
 * re-renders with identical content never restart the pipeline; every
 * generation, scope change, revocation and unmount invalidates old async work.
 */
export function useCollageScene(
  items: readonly JointCollageItem[],
  layoutMembers: readonly OutfitLayoutMember[] | undefined,
  options: { scope: string; restricted: boolean; onRefreshSignature?: () => unknown },
): JointCollageScene {
  const { scope, restricted, onRefreshSignature } = options;
  const authScope = scope || 'default';
  const signature = restricted
    ? 'restricted'
    : items.length === 0
      ? 'empty'
      : requestSignature(items, layoutMembers, authScope);

  const [snapshot, setSnapshot] = useState<SceneSnapshot | null>(null);
  const [attempt, setAttempt] = useState(0);
  const generationRef = useRef(0);
  const latestAuthRef = useRef({ signature, restricted: Boolean(restricted) });
  latestAuthRef.current = { signature, restricted: Boolean(restricted) };
  const refreshRef = useRef(onRefreshSignature);
  refreshRef.current = onRefreshSignature;
  const autoRefreshRef = useRef(false);
  const batchRef = useRef('');
  const scopeRef = useRef(authScope);

  useEffect(() => {
    if (restricted || !items.length) {
      setSnapshot(null);
      autoRefreshRef.current = false;
      return;
    }
    const currentSignature = signature;
    const gen = generationRef.current + 1;
    generationRef.current = gen;
    const controller = new AbortController();
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const authCurrent = () =>
      !cancelled &&
      generationRef.current === gen &&
      !latestAuthRef.current.restricted &&
      latestAuthRef.current.signature === currentSignature;
    const isCurrent = () => !controller.signal.aborted && authCurrent();

    if (scopeRef.current !== authScope) {
      scopeRef.current = authScope;
      autoRefreshRef.current = false;
    }

    const entries = buildJointEntries(items, layoutMembers, authScope);
    const results = new Map<string, CollageVariant | null>();
    const images = new Map<string, HTMLImageElement>();
    const tasks = entries.filter(entry => entry.src);
    const batchKey = stableSerialize(entries.map(e => [e.internalKey, e.src ? 1 : 0]).sort());
    if (batchRef.current !== batchKey) {
      autoRefreshRef.current = false;
      batchRef.current = batchKey;
    }

    let pendingPlan: AbortController | undefined;
    const finalize = async (timedOut: boolean) => {
      if (!authCurrent()) return;
      pendingPlan?.abort();
      const solve = new AbortController();
      pendingPlan = solve;
      const batch = new Map(results);
      const built = buildLayoutItems(entries, batch);
      let plan: ScenePlan | null = null;
      try {
        const policy = stableSerialize([COLLAGE_PLAN_POLICY, authScope, entries.map(e => e.planVersion).sort()]);
        plan = await requestScenePlan(canonicalSceneInput(built.layoutItems, policy), solve.signal);
      } catch {
        // A failed board does not block the other cards or member details.
      }
      if (!authCurrent() || solve.signal.aborted) return;
      const fault = plan === null;
      const placementByIndex = new Map<number, { boardIndex: number; role: CollageRole }>();
      if (plan) {
        plan.boards.forEach((board, boardIndex) => {
          for (const placement of board.placements) {
            if (!placementByIndex.has(placement.itemIndex)) {
              placementByIndex.set(placement.itemIndex, { boardIndex, role: placement.role });
            }
          }
        });
      }
      const members: JointMemberView[] = entries.map((entry, i) => {
        const placed = placementByIndex.get(entry.index);
        return {
          index: entry.index,
          id: entry.id,
          internalKey: entry.internalKey,
          kind: entry.kind,
          name: entry.name,
          src: entry.src,
          image: built.usable[i] ? images.get(entry.analysisKey) : undefined,
          foreground: built.layoutItems[i]?.foregroundBox,
          role: placed?.role ?? entry.role,
          missing: !built.usable[i],
          degradedAlpha: built.degraded[i],
          boardIndex: placed?.boardIndex ?? null,
        };
      });
      const missingCount = members.filter((member) => member.missing).length;
      const alphaDegraded = members.some((member) => member.degradedAlpha);
      const failedCount = entries.filter(
        (entry) => entry.src.length > 0 && !batch.get(entry.analysisKey),
      ).length;
      const state: SceneSnapshot['state'] =
        plan && plan.state === 'ready' && !fault && failedCount === 0 && missingCount === 0 && !alphaDegraded
          ? 'ready'
          : 'degraded';
      setSnapshot({
        signature: currentSignature,
        attempt,
        state,
        plan,
        members,
        missingCount,
        failedCount,
        timedOut,
        alphaDegraded,
        canRetry: fault || failedCount > 0 || timedOut,
      });
      if (failedCount > 0 && !timedOut) {
        const refresh = refreshRef.current;
        if (refresh && !autoRefreshRef.current) {
          autoRefreshRef.current = true;
          try {
            void Promise.resolve(refresh()).catch(() => undefined);
          } catch {
            // A throwing refresh callback must not break the degraded view.
          }
        }
      } else if (!timedOut) {
        autoRefreshRef.current = false;
      }
    };

    if (tasks.length === 0) {
      void finalize(false);
      return () => { cancelled = true; pendingPlan?.abort(); };
    }

    setSnapshot({
      signature: currentSignature,
      attempt,
      state: 'pending',
      plan: null,
      members: [],
      missingCount: 0,
      failedCount: 0,
      timedOut: false,
      alphaDegraded: false,
      canRetry: false,
    });

    // A slow response can recover the whole batch once. A manual retry,
    // a new snapshot or revocation cancels every outstanding image first.
    const hardStop = setTimeout(() => controller.abort(), 15000);
    let timedOut = false;
    let completedAtTimeout = 0;
    timerId = setTimeout(() => {
      if (!isCurrent()) return;
      timedOut = true;
      completedAtTimeout = images.size;
      void finalize(true);
    }, COLLAGE_LOAD_TIMEOUT_MS);
    let cursor = 0;
    const worker = async () => {
      while (isCurrent()) {
        const task = tasks[cursor++];
        if (!task) return;
        const img = await decodeWhenAvailable(task.src, controller.signal);
        if (!isCurrent()) return;
        if (!img) {
          results.set(task.analysisKey, null);
          continue;
        }
        const decodedKey = task.analysisKey + '/' + img.naturalWidth + 'x' + img.naturalHeight;
        const value = await loadSharedAnalysis(decodedKey, active => readTiledCollageVariant(img, task.bag, active), { isCurrent });
        if (!isCurrent()) return;
        if (value && value.quality !== 'empty') images.set(task.analysisKey, img);
        results.set(task.analysisKey, value);
      }
    };
    const concurrency = Math.min(COLLAGE_DECODE_CONCURRENCY, tasks.length);
    void Promise.all(Array.from({ length: concurrency }, worker)).then(() => {
      clearTimeout(timerId);
      clearTimeout(hardStop);
      if (!authCurrent()) return;
      if (!timedOut || images.size > completedAtTimeout) void finalize(controller.signal.aborted);
    });
    return () => {
      cancelled = true;
      clearTimeout(timerId);
      clearTimeout(hardStop);
      controller.abort();
      pendingPlan?.abort();
    };
    // Content signature covers items/layoutMembers/scope; inline arrays and
    // callbacks with unchanged content never restart the load pipeline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, attempt, restricted]);

  const retry = useCallback(() => {
    autoRefreshRef.current = false;
    setAttempt((value) => value + 1);
  }, []);

  const emptyScene = (state: CollageSceneState): JointCollageScene => ({
    state,
    plan: null,
    members: [],
    missingCount: 0,
    failedCount: 0,
    timedOut: false,
    alphaDegraded: false,
    canRetry: false,
    retry,
  });

  if (restricted) return emptyScene('restricted');
  if (items.length === 0) return emptyScene('empty');
  if (!snapshot || snapshot.signature !== signature || snapshot.attempt !== attempt) {
    return emptyScene('pending');
  }
  return {
    state: snapshot.state,
    plan: snapshot.plan,
    members: snapshot.members,
    missingCount: snapshot.missingCount,
    failedCount: snapshot.failedCount,
    timedOut: snapshot.timedOut,
    alphaDegraded: snapshot.alphaDegraded,
    canRetry: snapshot.canRetry,
    retry,
  };
}
