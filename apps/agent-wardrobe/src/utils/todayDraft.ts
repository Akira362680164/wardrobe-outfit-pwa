import type {
  Garment,
  LatestPush,
  OutfitLayoutMember,
  PlanEntry,
  TodayView,
} from '../contract';

export interface TodayDraft {
  date: string;
  basePlanId: string;
  basePlanRevision: number;
  baseTitle: string;
  baseScene?: string;
  baseNotes?: string;
  originalItemIds: string[];
  itemIds: string[];
  originalLayoutMembers?: OutfitLayoutMember[];
  layoutMembers?: OutfitLayoutMember[];
}

export interface DraftAdoptArgs {
  date: string;
  title: string;
  scene?: string;
  itemIds: string[];
  layoutMembers?: OutfitLayoutMember[];
  notes?: string;
  clientMutationId: string;
}

export interface MutationAttempt {
  signature: string;
  id: string;
}

export const ADOPT_READBACK_FAILURE_MESSAGE = '已提交，暂时无法确认结果。请重试。';

export function formatAdoptWriteError(err: unknown): string {
  const raw =
    err instanceof Error && err.message.trim()
      ? err.message
          .trim()
          .replace(/[。.!！]+$/u, '')
          .replace(/[，,]?\s*请重试$/u, '')
      : '采用失败';
  return `写入失败：${raw}。草稿已保留，请重试。`;
}

export function sameIdList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function cloneLayoutMembers(list?: readonly OutfitLayoutMember[]): OutfitLayoutMember[] | undefined {
  return list?.length ? list.map((m) => ({ ...m })) : undefined;
}

export function createTodayDraft(date: string, plan: PlanEntry): TodayDraft {
  const layoutMembers = cloneLayoutMembers(plan.layoutMembers);
  return {
    date,
    basePlanId: plan.id,
    basePlanRevision: plan.revision,
    baseTitle: plan.title,
    baseScene: plan.scene,
    ...(plan.notes ? { baseNotes: plan.notes } : {}),
    originalItemIds: [...plan.itemIds],
    itemIds: [...plan.itemIds],
    ...(layoutMembers ? { originalLayoutMembers: cloneLayoutMembers(layoutMembers), layoutMembers } : {}),
  };
}

export function isDraftDirty(draft: TodayDraft): boolean {
  if (!sameIdList(draft.itemIds, draft.originalItemIds)) return true;
  return JSON.stringify(draft.layoutMembers ?? []) !== JSON.stringify(draft.originalLayoutMembers ?? []);
}

export function replaceDraftItem(
  draft: TodayDraft,
  slotIndex: number,
  garmentId: string,
  garmentMap?: ReadonlyMap<string, Pick<Garment, 'category'>>,
): TodayDraft {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= draft.itemIds.length) {
    return draft;
  }
  const previousId = draft.itemIds[slotIndex]!;
  if (previousId === garmentId) return draft;
  if (draft.itemIds.includes(garmentId)) return draft;
  const itemIds = [...draft.itemIds];
  itemIds[slotIndex] = garmentId;

  let layoutMembers = draft.layoutMembers;
  if (layoutMembers?.length) {
    const prevCat = garmentMap?.get(previousId)?.category;
    const nextCat = garmentMap?.get(garmentId)?.category;
    const sameCategory = !prevCat || !nextCat || prevCat === nextCat;
    const nextLayout = sameCategory
      ? layoutMembers.map((m) => (m.garmentId === previousId ? { ...m, garmentId } : { ...m }))
      : layoutMembers.filter((m) => m.garmentId !== previousId).map((m) => ({ ...m }));
    layoutMembers = nextLayout.length ? nextLayout : undefined;
  }

  return { ...draft, itemIds, layoutMembers };
}

export function restoreDraft(draft: TodayDraft): TodayDraft {
  return {
    ...draft,
    itemIds: [...draft.originalItemIds],
    layoutMembers: cloneLayoutMembers(draft.originalLayoutMembers),
  };
}

export function isDraftStale(draft: TodayDraft, today: TodayView): boolean {
  if (today.date !== draft.date) return true;
  if (today.worn) return true;
  const plan = today.primary;
  if (!plan) return true;
  if (plan.status === 'worn') return true;
  if (plan.id !== draft.basePlanId) return true;
  if (plan.revision !== draft.basePlanRevision) return true;
  if (plan.title !== draft.baseTitle) return true;
  if ((plan.scene ?? '') !== (draft.baseScene ?? '')) return true;
  if (!sameIdList(plan.itemIds, draft.originalItemIds)) return true;
  return false;
}

export function selectReplacementCandidates(
  garments: Garment[],
  category: string | undefined,
  currentItemIds: string[],
): Garment[] {
  if (!category) return [];
  const inOutfit = new Set(currentItemIds);
  return garments.filter(
    (garment) =>
      garment.status === 'active' && garment.category === category && !inOutfit.has(garment.id),
  );
}

export function diffDraftSlots(
  draft: TodayDraft,
): Array<{ slotIndex: number; fromId: string; toId: string }> {
  const changes: Array<{ slotIndex: number; fromId: string; toId: string }> = [];
  const length = Math.max(draft.originalItemIds.length, draft.itemIds.length);
  for (let index = 0; index < length; index += 1) {
    const fromId = draft.originalItemIds[index];
    const toId = draft.itemIds[index];
    if (fromId && toId && fromId !== toId) {
      changes.push({ slotIndex: index, fromId, toId });
    }
  }
  return changes;
}

/** 显式采用只带 date/title/scene/itemIds/layoutMembers?/notes?/clientMutationId，不携带旧 outfitId 或 planId。 */
export function buildDraftAdoptArgs(draft: TodayDraft, clientMutationId: string): DraftAdoptArgs {
  const layoutMembers = cloneLayoutMembers(draft.layoutMembers);
  const itemsChanged = !sameIdList(draft.itemIds, draft.originalItemIds);
  return {
    date: draft.date,
    title: draft.baseTitle,
    scene: draft.baseScene,
    itemIds: [...draft.itemIds],
    ...(layoutMembers ? { layoutMembers } : {}),
    ...(draft.baseNotes && !itemsChanged ? { notes: draft.baseNotes } : {}),
    clientMutationId,
  };
}

export function draftPayloadSignature(draft: TodayDraft): string {
  const itemsChanged = !sameIdList(draft.itemIds, draft.originalItemIds);
  return JSON.stringify({
    date: draft.date,
    title: draft.baseTitle,
    scene: draft.baseScene ?? null,
    itemIds: draft.itemIds,
    layoutMembers: draft.layoutMembers ?? [],
    notes: itemsChanged ? null : (draft.baseNotes ?? null),
  });
}

export function resolveMutationAttempt(
  previous: MutationAttempt | null,
  signature: string,
  makeId: () => string,
): MutationAttempt {
  if (previous && previous.signature === signature) return previous;
  return { signature, id: makeId() };
}

export function resolvePlanReason(
  plan: PlanEntry | null | undefined,
  push: LatestPush | null | undefined,
): string {
  if (!plan) return '';
  const notes = plan.notes?.trim();
  if (notes) return notes;
  const pushText = push?.text?.trim();
  if (push && pushText) {
    const sameItems = push.itemIds.length > 0 && sameIdSet(push.itemIds, plan.itemIds);
    const sameOutfit = !push.outfitId || !plan.outfitId || push.outfitId === plan.outfitId;
    if (sameItems && sameOutfit) return pushText;
  }
  return '';
}

/** 采用写入后必须用 GET getToday 读回确认新主推 id 与 itemIds（及 layoutMembers 若提供）一致，才可清空草稿。 */
export function isAdoptedPlanConfirmed(
  today: TodayView,
  adoptedPlan: PlanEntry,
  expectedItemIds: string[],
  expectedLayoutMembers?: readonly OutfitLayoutMember[],
): boolean {
  if (today.worn) return false;
  const primary = today.primary;
  if (!primary) return false;
  if (primary.id !== adoptedPlan.id) return false;
  if (!sameIdList(primary.itemIds, adoptedPlan.itemIds)) return false;
  if (!sameIdList(primary.itemIds, expectedItemIds)) return false;
  if (expectedLayoutMembers?.length) {
    const key = (list?: readonly OutfitLayoutMember[]) =>
      JSON.stringify(
        [...(list ?? [])]
          .map((m) => ({
            garmentId: m.garmentId,
            layerRole: m.layerRole ?? null,
            layerOrder: m.layerOrder ?? null,
            bodyZone: m.bodyZone ?? null,
          }))
          .sort((a, b) => a.garmentId.localeCompare(b.garmentId)),
      );
    if (key(primary.layoutMembers) !== key(expectedLayoutMembers)) return false;
  }
  return true;
}
