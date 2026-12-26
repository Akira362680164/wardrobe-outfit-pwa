import { describe, expect, it } from 'vitest';
import type { Garment, LatestPush, PlanEntry, TodayView } from '../contract';
import { createMockSource } from '../data/mockSource';
import {
  ADOPT_READBACK_FAILURE_MESSAGE,
  buildDraftAdoptArgs,
  createTodayDraft,
  diffDraftSlots,
  draftPayloadSignature,
  formatAdoptWriteError,
  isAdoptedPlanConfirmed,
  isDraftDirty,
  isDraftStale,
  replaceDraftItem,
  resolveMutationAttempt,
  resolvePlanReason,
  restoreDraft,
  selectReplacementCandidates,
} from './todayDraft';

function makeGarment(partial: Partial<Garment> & { id: string }): Garment {
  return {
    revision: 1,
    name: partial.name ?? `单品-${partial.id}`,
    category: 'tops',
    colors: { mode: 'single', primary: '米白' },
    seasons: ['all'],
    styles: ['casual'],
    locationId: 'loc-main',
    status: 'active',
    wornDates: [],
    images: [],
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  };
}

function makePlan(partial: Partial<PlanEntry> = {}): PlanEntry {
  return {
    id: 'plan-1',
    revision: 3,
    date: '2026-12-24',
    role: 'primary',
    status: 'planned',
    title: '暖驼通勤叠穿',
    scene: '工作日通勤 · 室内有暖气',
    outfitId: 'out-01',
    itemIds: ['g-01', 'g-05', 'g-15', 'g-28'],
    updatedAt: '2026-12-24T07:00:00.000Z',
    ...partial,
  };
}

function makeToday(partial: Partial<TodayView> = {}): TodayView {
  return {
    date: '2026-12-24',
    weather: null,
    primary: makePlan(),
    backups: [],
    worn: null,
    nextTrip: null,
    latestPush: null,
    syncVersion: 12,
    ...partial,
  };
}

describe('today draft replace/restore', () => {
  it('replaces at a stable slot, alerts dirty state and restores in one step', () => {
    const draft = createTodayDraft('2026-12-24', makePlan());
    expect(isDraftDirty(draft)).toBe(false);
    expect(draft.itemIds).toEqual(['g-01', 'g-05', 'g-15', 'g-28']);

    const once = replaceDraftItem(draft, 1, 'g-08');
    expect(once.itemIds).toEqual(['g-01', 'g-08', 'g-15', 'g-28']);
    expect(isDraftDirty(once)).toBe(true);

    const twice = replaceDraftItem(once, 3, 'g-29');
    expect(twice.itemIds).toEqual(['g-01', 'g-08', 'g-15', 'g-29']);
    expect(diffDraftSlots(twice)).toEqual([
      { slotIndex: 1, fromId: 'g-05', toId: 'g-08' },
      { slotIndex: 3, fromId: 'g-28', toId: 'g-29' },
    ]);

    const restored = restoreDraft(twice);
    expect(restored.itemIds).toEqual(draft.originalItemIds);
    expect(isDraftDirty(restored)).toBe(false);
  });

  it('ignores duplicate, same-slot and out-of-range replacements', () => {
    const draft = createTodayDraft('2026-12-24', makePlan());
    expect(replaceDraftItem(draft, 1, 'g-01')).toBe(draft);
    expect(replaceDraftItem(draft, 1, 'g-05')).toBe(draft);
    expect(replaceDraftItem(draft, -1, 'g-08')).toBe(draft);
    expect(replaceDraftItem(draft, 9, 'g-08')).toBe(draft);
  });
});

describe('draft adopt payload & mutation id reuse', () => {
  it('builds explicit adopt args without old outfitId or planId', () => {
    const draft = replaceDraftItem(createTodayDraft('2026-12-24', makePlan()), 0, 'g-04');
    const args = buildDraftAdoptArgs(draft, 'mut-1');
    expect(args).toEqual({
      date: '2026-12-24',
      title: '暖驼通勤叠穿',
      scene: '工作日通勤 · 室内有暖气',
      itemIds: ['g-04', 'g-05', 'g-15', 'g-28'],
      clientMutationId: 'mut-1',
    });
    expect('outfitId' in args).toBe(false);
    expect('planId' in args).toBe(false);
    args.itemIds.push('g-99');
    expect(draft.itemIds).toEqual(['g-04', 'g-05', 'g-15', 'g-28']);
  });

  it('reuses clientMutationId while the draft payload is unchanged and renews after edits', () => {
    let seq = 0;
    const nextId = () => {
      seq += 1;
      return `mut-${seq}`;
    };
    const draft = replaceDraftItem(createTodayDraft('2026-12-24', makePlan()), 1, 'g-08');
    const sig1 = draftPayloadSignature(draft);
    const first = resolveMutationAttempt(null, sig1, nextId);
    expect(first.id).toBe('mut-1');

    const retry = resolveMutationAttempt(first, draftPayloadSignature(draft), nextId);
    expect(retry.id).toBe('mut-1');

    const edited = replaceDraftItem(draft, 2, 'g-16');
    const changed = resolveMutationAttempt(retry, draftPayloadSignature(edited), nextId);
    expect(changed.id).toBe('mut-2');
    expect(draftPayloadSignature(edited)).not.toBe(sig1);
  });

  it('formats retryable inline messages for readback and write failures', () => {
    expect(ADOPT_READBACK_FAILURE_MESSAGE).toBe('已提交，暂时无法确认结果。请重试。');
    expect(
      formatAdoptWriteError(new Error('模拟故障：adoptRecommendation 暂时不可用，请重试')),
    ).toBe('写入失败：模拟故障：adoptRecommendation 暂时不可用。草稿已保留，请重试。');
    expect(formatAdoptWriteError(new Error('网络异常'))).toBe(
      '写入失败：网络异常。草稿已保留，请重试。',
    );
    expect(formatAdoptWriteError(null)).toBe('写入失败：采用失败。草稿已保留，请重试。');
  });
});

describe('adopt readback confirmation', () => {
  it('requires matching primary id and itemIds from GET today', () => {
    const adopted = makePlan({
      id: 'plan-new',
      outfitId: undefined,
      itemIds: ['g-01', 'g-08', 'g-15', 'g-28'],
    });
    const expected = ['g-01', 'g-08', 'g-15', 'g-28'];
    expect(isAdoptedPlanConfirmed(makeToday({ primary: adopted }), adopted, expected)).toBe(true);

    expect(
      isAdoptedPlanConfirmed(makeToday({ primary: makePlan({ id: 'plan-old' }) }), adopted, expected),
    ).toBe(false);
    expect(
      isAdoptedPlanConfirmed(
        makeToday({ primary: { ...adopted, itemIds: ['g-01', 'g-05', 'g-15', 'g-28'] } }),
        adopted,
        expected,
      ),
    ).toBe(false);
    expect(isAdoptedPlanConfirmed(makeToday({ primary: null }), adopted, expected)).toBe(false);
    expect(
      isAdoptedPlanConfirmed(
        makeToday({ primary: adopted, worn: { ...adopted, status: 'worn' } }),
        adopted,
        expected,
      ),
    ).toBe(false);
  });

  it('confirms the real mock source readback after adopting replaced items', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const before = await source.getToday();
    const draft = replaceDraftItem(
      createTodayDraft(before.date, before.primary!),
      before.primary!.itemIds.length - 1,
      'g-29',
    );
    const args = buildDraftAdoptArgs(draft, 'mut-readback');
    const res = await source.adoptRecommendation(args);
    expect('outfitId' in args).toBe(false);

    // 模拟写入成功但首次 GET 读回失败：草稿/mutationId 保留，同 ID 重试后读回确认成功
    const originalGetToday = source.getToday;
    let failOnce = true;
    source.getToday = async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('readback temporary failure');
      }
      return originalGetToday();
    };
    await expect(source.getToday()).rejects.toThrow('readback temporary failure');
    expect(failOnce).toBe(false);

    const replay = await source.adoptRecommendation(buildDraftAdoptArgs(draft, 'mut-readback'));
    expect(replay.plan.id).toBe(res.plan.id);
    expect(replay.plan.itemIds).toEqual(res.plan.itemIds);

    const after = await source.getToday();
    expect(isAdoptedPlanConfirmed(after, replay.plan, draft.itemIds)).toBe(true);
    expect(after.primary?.id).toBe(res.plan.id);
    expect(after.primary?.itemIds).toEqual(draft.itemIds);
  });
});

describe('stale draft detection', () => {
  it('keeps draft when base plan is unchanged and drops it on any rebind risk', () => {
    const draft = replaceDraftItem(createTodayDraft('2026-12-24', makePlan()), 1, 'g-08');
    const base = makeToday();
    expect(isDraftStale(draft, base)).toBe(false);

    expect(isDraftStale(draft, makeToday({ date: '2026-12-25' }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: null }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ worn: makePlan({ status: 'worn' }) }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: makePlan({ status: 'worn' }) }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: makePlan({ id: 'plan-2' }) }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: makePlan({ revision: 4 }) }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: makePlan({ title: '新标题' }) }))).toBe(true);
    expect(isDraftStale(draft, makeToday({ primary: makePlan({ scene: '其他场景' }) }))).toBe(true);
    expect(
      isDraftStale(draft, makeToday({ primary: makePlan({ itemIds: ['g-01', 'g-05', 'g-15', 'g-29'] }) })),
    ).toBe(true);
  });
});

describe('replacement candidates and reason', () => {
  it('lists only active same-category garments not already in the outfit', () => {
    const garments = [
      makeGarment({ id: 'g-05', category: 'tops', status: 'active' }),
      makeGarment({ id: 'g-08', category: 'tops', status: 'active' }),
      makeGarment({ id: 'g-07', category: 'tops', status: 'laundry' }),
      makeGarment({ id: 'g-12', category: 'tops', status: 'repair' }),
      makeGarment({ id: 'g-14', category: 'tops', status: 'archived' }),
      makeGarment({ id: 'g-15', category: 'pants', status: 'active' }),
      makeGarment({ id: 'g-23', category: 'skirts', status: 'active' }),
    ];
    const result = selectReplacementCandidates(garments, 'tops', ['g-01', 'g-05', 'g-15', 'g-28']);
    expect(result.map((item) => item.id)).toEqual(['g-08']);
    expect(selectReplacementCandidates(garments, undefined, [])).toEqual([]);
    expect(selectReplacementCandidates(garments, 'bags', [])).toEqual([]);
  });

  it('includes active same-category garments without images so collage can fall back to name', () => {
    const garments = [
      makeGarment({ id: 'g-08', category: 'tops', status: 'active', images: [] }),
    ];
    expect(selectReplacementCandidates(garments, 'tops', ['g-05']).map((g) => g.id)).toEqual([
      'g-08',
    ]);
  });

  it('migrates layoutMembers on same-category swap and drops entry on cross-category swap', () => {
    const plan = makePlan({
      itemIds: ['g-01', 'g-05', 'g-15'],
      layoutMembers: [
        { garmentId: 'g-01', layerRole: 'outer', layerOrder: 0 },
        { garmentId: 'g-05', layerRole: 'mid', layerOrder: 1 },
      ],
    });
    const map = new Map([
      ['g-01', { category: 'tops' }],
      ['g-05', { category: 'tops' }],
      ['g-08', { category: 'tops' }],
      ['g-15', { category: 'pants' }],
      ['g-99', { category: 'skirts' }],
    ]);
    const draft = createTodayDraft('2026-12-24', plan);
    const sameCat = replaceDraftItem(draft, 1, 'g-08', map);
    expect(sameCat.layoutMembers).toEqual([
      { garmentId: 'g-01', layerRole: 'outer', layerOrder: 0 },
      { garmentId: 'g-08', layerRole: 'mid', layerOrder: 1 },
    ]);
    expect(buildDraftAdoptArgs(sameCat, 'mut-lm').layoutMembers).toEqual(sameCat.layoutMembers);

    const crossCat = replaceDraftItem(sameCat, 0, 'g-99', map);
    expect(crossCat.layoutMembers).toEqual([
      { garmentId: 'g-08', layerRole: 'mid', layerOrder: 1 },
    ]);
    const restored = restoreDraft(crossCat);
    expect(restored.layoutMembers).toEqual(plan.layoutMembers);
    expect(isDraftDirty(restored)).toBe(false);
  });

  it('resolves concrete reason from notes or matching push, never filler copy or stale swapped items', () => {
    const plan = makePlan();
    const push: LatestPush = {
      id: 'push-1',
      title: '早间建议',
      text: '今天早晚凉，建议大衣叠穿毛衣配黑色短靴。',
      itemIds: ['g-01', 'g-05', 'g-15', 'g-28'],
      outfitId: 'out-01',
      at: '2026-12-24T07:35:00+08:00',
    };

    expect(resolvePlanReason(makePlan({ notes: '手动备注理由' }), push)).toBe('手动备注理由');
    expect(resolvePlanReason(plan, push)).toBe('今天早晚凉，建议大衣叠穿毛衣配黑色短靴。');

    // 鞋子已换掉后，旧推送文案不得再出现在推荐理由里
    const shoesReplacedPlan = { ...plan, itemIds: ['g-01', 'g-05', 'g-15', 'g-29'] };
    expect(resolvePlanReason(shoesReplacedPlan, push)).toBe('');
    const adoptedNoOutfitId: PlanEntry = {
      ...plan,
      id: 'plan-new',
      outfitId: undefined,
      itemIds: ['g-01', 'g-05', 'g-15', 'g-29'],
    };
    expect(resolvePlanReason(adoptedNoOutfitId, push)).toBe('');
    expect(resolvePlanReason(plan, { ...push, outfitId: 'out-06' })).toBe('');
    expect(resolvePlanReason(plan, null)).toBe('');
    expect(resolvePlanReason(null, push)).toBe('');
  });

  it('drops stale baseNotes when items change in buildDraftAdoptArgs and keeps them when restored', () => {
    const plan = makePlan({ notes: '外层硬壳防风，内层抓绒保暖' });
    const draft = createTodayDraft('2026-12-24', plan);
    expect(buildDraftAdoptArgs(draft, 'mut-same').notes).toBe('外层硬壳防风，内层抓绒保暖');

    const swapped = replaceDraftItem(draft, 0, 'g-04');
    const swappedArgs = buildDraftAdoptArgs(swapped, 'mut-swapped');
    expect('notes' in swappedArgs).toBe(false);
    expect(draftPayloadSignature(swapped)).not.toBe(draftPayloadSignature(draft));

    const restored = restoreDraft(swapped);
    expect(buildDraftAdoptArgs(restored, 'mut-restored').notes).toBe('外层硬壳防风，内层抓绒保暖');
  });
});
