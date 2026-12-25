import type {
  Garment,
  LatestPush,
  PlanEntry,
  TodayView,
} from '../contract';

export interface TodayDraft {
  date: string;
  basePlanId: string;
  basePlanRevision: number;
  baseTitle: string;
  baseScene?: string;
  originalItemIds: string[];
  itemIds: string[];
}

export interface DraftAdoptArgs {
  date: string;
  title: string;
  scene?: string;
  itemIds: string[];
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

export function createTodayDraft(date: string, plan: PlanEntry): TodayDraft {
  return {
    date,
    basePlanId: plan.id,
    basePlanRevision: plan.revision,
    baseTitle: plan.title,
    baseScene: plan.scene,
    originalItemIds: [...plan.itemIds],
    itemIds: [...plan.itemIds],
  };
}

export function isDraftDirty(draft: TodayDraft): boolean {
  return !sameIdList(draft.itemIds, draft.originalItemIds);
}

export function replaceDraftItem(
  draft: TodayDraft,
  slotIndex: number,
  garmentId: string,
): TodayDraft {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= draft.itemIds.length) {
    return draft;
  }
  if (draft.itemIds[slotIndex] === garmentId) return draft;
  if (draft.itemIds.includes(garmentId)) return draft;
  const itemIds = [...draft.itemIds];
  itemIds[slotIndex] = garmentId;
  return { ...draft, itemIds };
}

export function restoreDraft(draft: TodayDraft): TodayDraft {
  return { ...draft, itemIds: [...draft.originalItemIds] };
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

/** 显式采用只带 date/title/scene/itemIds/clientMutationId，不携带旧 outfitId 或 planId。 */
export function buildDraftAdoptArgs(draft: TodayDraft, clientMutationId: string): DraftAdoptArgs {
  return {
    date: draft.date,
    title: draft.baseTitle,
    scene: draft.baseScene,
    itemIds: [...draft.itemIds],
    clientMutationId,
  };
}

export function draftPayloadSignature(draft: TodayDraft): string {
  return JSON.stringify({
    date: draft.date,
    title: draft.baseTitle,
    scene: draft.baseScene ?? null,
    itemIds: draft.itemIds,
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

/** 采用写入后必须用 GET getToday 读回确认新主推 id 与 itemIds 一致，才可清空草稿。 */
export function isAdoptedPlanConfirmed(
  today: TodayView,
  adoptedPlan: PlanEntry,
  expectedItemIds: string[],
): boolean {
  if (today.worn) return false;
  const primary = today.primary;
  if (!primary) return false;
  if (primary.id !== adoptedPlan.id) return false;
  if (!sameIdList(primary.itemIds, adoptedPlan.itemIds)) return false;
  if (!sameIdList(primary.itemIds, expectedItemIds)) return false;
  return true;
}
