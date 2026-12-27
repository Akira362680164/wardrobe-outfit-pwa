import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import {
  ActionError,
  getCategoryLabel,
  getSubcategoryLabel,
  type Garment,
  type PlanEntry,
} from '../contract';
import { copyText, formatDateWithWeekday, makeMutationId } from '../utils/helpers';
import { COMMON_PROMPTS, buildPlanOutfitImagePrompt } from '../utils/prompts';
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
  selectReplacementCandidates,
  type MutationAttempt,
  type TodayDraft,
} from '../utils/todayDraft';
import { readClosetPages } from '../utils/closetCounts';
import { pickPrimaryImage } from '../utils/collageLayout';
import {addAuthorityDays} from "../utils/weatherForecast";
import {WeatherForecastCards} from "./WeatherForecastCards";
import {TomorrowOutfitPreview} from "./TomorrowOutfitPreview";
import { JOINT_COLLAGE, OutfitCollage } from './OutfitCollage';
import { buildOwnedCollageMembers } from '../utils/collageMembers';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Luggage,
  RotateCcw,
  Sparkles,
  Undo2,
} from './Icons';
import {
  ColorBadges,
  EmptyState,
  ErrorBlock,
  OverlaySheet,
  SmartImage,
} from './UiPrimitives';

export function TodayView({
  onOpenGarment,
  onOpenPacking,
  onToast,
  onRecordVersion,
  onDisconnected,
}: {
  onOpenGarment: (id: string) => void;
  onOpenPacking: (tripSlug: string) => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onRecordVersion: (version: number) => void;
  onDisconnected: () => void;
}) {
  const qc = useQueryClient();
  const [planDay,setPlanDay]=useState<"today"|"tomorrow">("today");
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<TodayDraft | null>(null);
  const [adoptError, setAdoptError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{
    index: number;
    planId: string;
    planRevision: number;
  } | null>(null);
  const adoptAttemptRef = useRef<MutationAttempt | null>(null);
  const suppressStaleForDraftRef = useRef<TodayDraft | null>(null);

  const todayQuery = useQuery({
    queryKey: ['today'],
    // Current weather freshness is independent of wardrobe syncVersion.
    // TanStack pauses background intervals; the server cache coalesces provider calls.
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      try {
        return await dataSource.getToday();
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const garmentsQuery = useQuery({
    queryKey: ['garments', 'all-index'],
    queryFn: () => readClosetPages(dataSource),
  });

  const garmentMap = useMemo(() => {
    const map = new Map<string, Garment>();
    for (const g of garmentsQuery.data?.items ?? []) map.set(g.id, g);
    return map;
  }, [garmentsQuery.data]);

  const draftChangeCount = useMemo(
    () => (draft ? diffDraftSlots(draft).length : 0),
    [draft],
  );

  const activePlanId = todayQuery.data
    ? (todayQuery.data.worn ?? todayQuery.data.primary)?.id ?? null
    : null;
  const activePlanRevision = todayQuery.data
    ? (todayQuery.data.worn ?? todayQuery.data.primary)?.revision ?? null
    : null;

  // 刷新或主推变动后，旧快照草稿立即作废，避免错绑到新计划。
  useEffect(() => {
    const today = todayQuery.data;
    if (!draft || !today) return;
    if (isDraftStale(draft, today)) {
      const wasAdopted = suppressStaleForDraftRef.current === draft;
      suppressStaleForDraftRef.current = null;
      setDraft(null);
      setAdoptError(null);
      adoptAttemptRef.current = null;
      setSheet(null);
      if (!wasAdopted) {
        onToast('今日主推荐已更新，未采用的草稿已还原', 'warn');
      }
    }
  }, [draft, todayQuery.data, onToast]);

  useEffect(() => {
    if (
      sheet &&
      (sheet.planId !== activePlanId || sheet.planRevision !== activePlanRevision)
    ) {
      setSheet(null);
    }
  }, [sheet, activePlanId, activePlanRevision]);

  const handleError = async (err: unknown) => {
    if (err instanceof ActionError && err.code === 'not_connected') {
      onDisconnected();
      return;
    }
    if (err instanceof ActionError && err.code === 'revision_conflict') {
      onToast('内容已在别处更新，已刷新', 'warn');
      await invalidateAllWardrobeQueries(qc);
      return;
    }
    onToast(err instanceof Error ? err.message : '操作失败，请重试', 'error');
  };

  const handleMarkWorn = async (plan: PlanEntry) => {
    if (draft || pendingKey !== null) return;
    setPendingKey('worn');
    try {
      const res = await dataSource.markWorn({
        date: plan.date,
        planId: plan.id,
        expectedRevision: plan.revision,
        clientMutationId: makeMutationId('worn'),
      });
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      onToast('已标记今天穿这套', 'success');
    } catch (err) {
      await handleError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const handleCancelWorn = async (plan: PlanEntry) => {
    if (draft || pendingKey !== null) return;
    setPendingKey('worn');
    try {
      const res = await dataSource.cancelWorn({
        date: plan.date,
        planId: plan.id,
        expectedRevision: plan.revision,
        clientMutationId: makeMutationId('unworn'),
      });
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      onToast('已取消今天已穿', 'info');
    } catch (err) {
      await handleError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const handleSwapBackup = async (plan: PlanEntry, date: string) => {
    if (draft || pendingKey !== null) return;
    const data = todayQuery.data;
    if (data && (data.worn || data.primary?.status === 'worn')) {
      onToast('请先取消已穿记录，再切换备选', 'warn');
      return;
    }
    setPendingKey(`swap-${plan.id}`);
    try {
      const res = await dataSource.swapBackup({
        date,
        backupPlanId: plan.id,
        expectedRevision: plan.revision,
        clientMutationId: makeMutationId('swap'),
      });
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      onToast(`已切换主计划为「${res.primary.title}」`, 'success');
    } catch (err) {
      await handleError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const handleAdoptPush = async () => {
    if (draft || pendingKey !== null) return;
    const data = todayQuery.data;
    if (data && (data.worn || data.primary?.status === 'worn')) return;
    const push = data?.latestPush;
    const date = data?.date;
    if (!push || !date) return;
    setPendingKey('adopt-push');
    try {
      const res = await dataSource.adoptRecommendation({
        date,
        title: push.title,
        itemIds: push.itemIds,
        outfitId: push.outfitId,
        clientMutationId: makeMutationId('adopt'),
      });
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      onToast('已采用为今日主计划', 'success');
    } catch (err) {
      await handleError(err);
    } finally {
      setPendingKey(null);
    }
  };

  if (todayQuery.isLoading) {
    return (
      <div className="today-page stack">
        <div className="today-date-row">
          <div className="skeleton" style={{ height: 30, width: 150, borderRadius: 12 }} />
          <div className="skeleton" style={{ height: 34, width: 150, borderRadius: 999 }} />
        </div>
        <div className="today-main-card">
          <div className="skeleton" style={{ height: 16, width: '36%', marginBottom: 12 }} />
          <div className="skeleton" style={{ height: 14, width: '66%', marginBottom: 12 }} />
          <div className="skeleton today-main-stage-skeleton" />
          <div className="skeleton" style={{ height: 44, marginTop: 14, borderRadius: 14 }} />
        </div>
        <div className="today-backup-grid" aria-hidden="true">
          {[0, 1].map((i) => (
            <div key={i} className="today-backup-card today-backup-card--skeleton">
              <div className="skeleton today-backup-collage-skeleton" />
              <div className="skeleton" style={{ height: 14, width: '72%' }} />
              <div className="skeleton" style={{ height: 12, width: '48%' }} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (todayQuery.isError && !todayQuery.data) {
    return (
      <ErrorBlock
        message={todayQuery.error instanceof Error ? todayQuery.error.message : '无法加载今日穿搭'}
        onRetry={() => void todayQuery.refetch()}
      />
    );
  }

  const today = todayQuery.data!;
  const { dateLabel, weekdayLabel } = formatDateWithWeekday(today.date);
  const activePlan = today.worn ?? today.primary;
  const isWorn = Boolean(today.worn || today.primary?.status === 'worn');
  const hasDirtyDraft = Boolean(draft && isDraftDirty(draft));
  const currentItemIds = draft ? draft.itemIds : activePlan?.itemIds ?? [];
  const currentLayoutMembers = draft ? draft.layoutMembers : activePlan?.layoutMembers;
  const mainCollage = buildOwnedCollageMembers(currentItemIds, garmentMap, currentLayoutMembers);
  const mainCollageItems = JOINT_COLLAGE
    ? mainCollage.items
    : currentItemIds.map((id) => ({ id, garment: garmentMap.get(id) }));
  const mainLayoutMembers = JOINT_COLLAGE ? mainCollage.layoutMembers : currentLayoutMembers;
  const baseReason = resolvePlanReason(activePlan, today.latestPush);
  const draftSummary =
    draftChangeCount > 0 ? `已换 ${draftChangeCount} 件，尚未采用` : '草稿未采用';
  const backupLockHint = hasDirtyDraft
    ? '采用或还原草稿后可切换'
    : isWorn
      ? '取消已穿后可切换'
      : null;
  const garmentIndexLoading = garmentsQuery.isLoading;
  const garmentsRefresh = () => garmentsQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined);

  const sheetSelectedId = sheet ? currentItemIds[sheet.index] : undefined;
  const sheetOpen = Boolean(sheet && sheetSelectedId);
  const selectedGarment = sheetSelectedId ? garmentMap.get(sheetSelectedId) : undefined;
  const selectedName = selectedGarment?.name ?? '单品';
  const candidates =
    sheet && sheetSelectedId
      ? selectReplacementCandidates(
          garmentsQuery.data?.items ?? [],
          selectedGarment?.category,
          currentItemIds,
        )
      : [];

  const openReplaceSheet = (index: number) => {
    if (!activePlan || pendingKey !== null) return;
    setSheet({ index, planId: activePlan.id, planRevision: activePlan.revision });
  };

  const closeSheet = () => setSheet(null);

  const handleReplace = (slotIndex: number, garmentId: string) => {
    if (!activePlan || isWorn || pendingKey !== null) return;
    const base = draft ?? createTodayDraft(today.date, activePlan);
    const next = replaceDraftItem(base, slotIndex, garmentId, garmentMap);
    if (next === base) return;
    suppressStaleForDraftRef.current = null;
    setAdoptError(null);
    if (isDraftDirty(next)) {
      setDraft(next);
    } else {
      setDraft(null);
      adoptAttemptRef.current = null;
    }
    // 选中替换品后立即关闭 Sheet，直接看到新拼贴并可继续点其他单品换件。
    setSheet(null);
  };

  const handleRestoreDraft = () => {
    if (!draft || pendingKey !== null) return;
    suppressStaleForDraftRef.current = null;
    setDraft(null);
    setAdoptError(null);
    adoptAttemptRef.current = null;
    setSheet(null);
    onToast('已还原为原推荐', 'info');
  };

  const handleAdoptDraft = async () => {
    if (!draft || !isDraftDirty(draft) || pendingKey !== null) return;
    const draftSnapshot = draft;
    const signature = draftPayloadSignature(draftSnapshot);
    const attempt = resolveMutationAttempt(adoptAttemptRef.current, signature, () =>
      makeMutationId('adopt-edit'),
    );
    adoptAttemptRef.current = attempt;
    setPendingKey('adopt');
    setAdoptError(null);
    let readbackUncertain = false;
    try {
      const res = await dataSource.adoptRecommendation(
        buildDraftAdoptArgs(draftSnapshot, attempt.id),
      );
      // 写入后必须等待 GET getToday 读回确认新主推 id 与 itemIds，绝不提前报成功或清草稿。
      let confirmedToday;
      try {
        confirmedToday = await dataSource.getToday();
      } catch {
        readbackUncertain = true;
        throw new ActionError('server', ADOPT_READBACK_FAILURE_MESSAGE);
      }
      if (!isAdoptedPlanConfirmed(confirmedToday, res.plan, draftSnapshot.itemIds, draftSnapshot.layoutMembers)) {
        readbackUncertain = true;
        throw new ActionError('server', ADOPT_READBACK_FAILURE_MESSAGE);
      }
      // 读回确认成功：抑制成功后的草稿过期提示，再清空草稿并更新缓存。
      suppressStaleForDraftRef.current = draftSnapshot;
      adoptAttemptRef.current = null;
      setDraft(null);
      setAdoptError(null);
      setSheet(null);
      onRecordVersion(confirmedToday.syncVersion);
      qc.setQueryData(['today'], confirmedToday);
      await invalidateAllWardrobeQueries(qc);
      onToast(`已采用「${res.plan.title}」为今日主推`, 'success');
    } catch (err) {
      if (err instanceof ActionError && err.code === 'not_connected') {
        onDisconnected();
        return;
      }
      if (err instanceof ActionError && err.code === 'revision_conflict') {
        onToast('内容已在别处更新，已刷新', 'warn');
        await invalidateAllWardrobeQueries(qc);
        return;
      }
      const message = readbackUncertain
        ? ADOPT_READBACK_FAILURE_MESSAGE
        : formatAdoptWriteError(err);
      setAdoptError(message);
    } finally {
      setPendingKey(null);
    }
  };

  const todayPrompt = COMMON_PROMPTS.find((p) => p.id === 'today')?.prompt;
  const mainImagePrompt = activePlan && !hasDirtyDraft
    ? buildPlanOutfitImagePrompt(activePlan, garmentMap)
    : null;
  const copyImagePrompt = async (prompt: string) => {
    const ok = await copyText(prompt);
    onToast(ok ? '穿搭生图指令已复制，回 AI 对话粘贴即可' : '复制失败，请重试', ok ? 'success' : 'warn');
  };

  return (
    <div className="today-page stack">
      <div className="today-date-row">
        <div className="today-date-block">
          <span className="today-date tabular">{dateLabel}</span>
          {weekdayLabel ? <span className="today-weekday">{weekdayLabel}</span> : null}
        </div>

      </div>

      <WeatherForecastCards today={today} readAt={todayQuery.dataUpdatedAt} onDisconnected={onDisconnected}/>
      <div className="segmented today-plan-tabs" role="tablist" aria-label="穿搭日期">
        <button type="button" role="tab" aria-selected={planDay==="today"} className={'seg-btn '+(planDay==="today"?'active':'')} onClick={()=>setPlanDay("today")}>今日穿搭</button>
        <button type="button" role="tab" aria-selected={planDay==="tomorrow"} className={'seg-btn '+(planDay==="tomorrow"?'active':'')} disabled={Boolean(pendingKey||sheetOpen||hasDirtyDraft||adoptError)} onClick={()=>setPlanDay("tomorrow")}>明日穿搭</button>
      </div>
      {planDay==="today"&&(pendingKey||sheetOpen||hasDirtyDraft||adoptError)&&<p className="muted-note">请先完成或还原今日修改，再查看明日计划。</p>}
      {planDay==="tomorrow"?<TomorrowOutfitPreview date={addAuthorityDays(today.date,1)} forecast={today.forecastDays?.find(f=>f.date===addAuthorityDays(today.date,1))} garments={garmentMap} refreshGarments={garmentsRefresh} onOpenGarment={onOpenGarment} onToast={onToast} onDisconnected={onDisconnected}/>:<>
      {todayQuery.isError ? (
        <div className="today-refresh-warning" role="status">
          <span>今日数据刷新失败，正在显示上次内容。</span>
          <button
            type="button"
            className="tap-link"
            onClick={() => void todayQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : null}

      <div className="today-hero-grid">
        <div className="stack">
          {activePlan ? (
            <section className="today-main-card" aria-label="今日主推荐">
              <div className="today-main-heading">
                <h2 className="today-main-title">{activePlan.title}</h2>
                {isWorn ? (
                  <span className="badge badge-success">今天已穿</span>
                ) : null}
              </div>
              {activePlan.scene ? <div className="today-main-scene">{activePlan.scene}</div> : null}
              {hasDirtyDraft ? (
                <p className="today-main-reason today-main-reason--draft">{draftSummary}</p>
              ) : baseReason ? (
                <p className="today-main-reason">{baseReason}</p>
              ) : null}

              {currentItemIds.length > 0 ? (
                <div className="today-main-stage">
                  {garmentIndexLoading ? (
                    <div className="skeleton today-main-stage-skeleton" aria-hidden="true" />
                  ) : (
                    <OutfitCollage
                      items={mainCollageItems}
                      layoutMembers={mainLayoutMembers}
                      variant="main"
                      interactive
                      ariaLabel="今日主推荐单品拼贴，点击单品可查看详情或更换"
                      onItemClick={(index) =>
                        openReplaceSheet(
                          JOINT_COLLAGE ? mainCollage.sourceIndices[index] ?? index : index,
                        )
                      }
                      onRefreshSignature={garmentsRefresh}
                    />
                  )}
                </div>
              ) : (
                <p className="muted-note" style={{ margin: '10px 0' }}>
                  这套还没有单品明细。
                </p>
              )}

              {hasDirtyDraft && adoptError && !sheetOpen ? (
                <div className="today-draft-box">
                  <div className="info-banner error" role="alert">
                    <AlertCircle size={15} aria-hidden="true" />
                    <span>{adoptError}</span>
                  </div>
                </div>
              ) : null}

              <div className="today-main-actions">
                {hasDirtyDraft ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ flex: 1 }}
                      disabled={pendingKey !== null}
                      onClick={() => void handleAdoptDraft()}
                    >
                      <Check size={16} />
                      <span>{pendingKey === 'adopt' ? '采用中…' : '采用为今日主推'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-soft"
                      disabled={pendingKey !== null}
                      onClick={handleRestoreDraft}
                    >
                      <RotateCcw size={15} />
                      <span>还原</span>
                    </button>
                  </>
                ) : isWorn ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={pendingKey !== null}
                    onClick={() => void handleCancelWorn(activePlan)}
                  >
                    <Undo2 size={16} />
                    <span>{pendingKey === 'worn' ? '提交中…' : '取消已穿'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-success btn-block"
                    disabled={pendingKey !== null}
                    onClick={() => void handleMarkWorn(activePlan)}
                  >
                    <Check size={16} />
                    <span>{pendingKey === 'worn' ? '提交中…' : '记录今天穿了这套'}</span>
                  </button>
                )}
              </div>

              {mainImagePrompt ? (
                <button type="button" className="tap-link" style={{ alignSelf: 'center', justifyContent: 'center', margin: 0 }}
                  onClick={() => void copyImagePrompt(mainImagePrompt)}>
                  复制穿搭生图指令
                </button>
              ) : null}

              {garmentsQuery.isError ? (
                <div className="today-garment-warning">
                  <span>单品图片信息未加载，拼贴暂以名称显示。</span>
                  <button
                    type="button"
                    className="tap-link"
                    onClick={() => void garmentsQuery.refetch()}
                  >
                    重试
                  </button>
                </div>
              ) : null}
            </section>
          ) : (
            <EmptyState
              icon={<Sparkles size={22} />}
              title="今天还没有穿搭计划"
              description="在对话里告诉我今天的场合或天气，生成方案后就能在这里一键确认。"
              promptToCopy={todayPrompt}
              promptLabel="复制指令：今天穿什么"
              onCopied={(msg, ok) => onToast(msg, ok ? 'success' : 'warn')}
            />
          )}

        </div>

        <div className="stack">
          {today.backups.length > 0 ? (
            <section className="today-backups" aria-label="备选方案">
              <div className="today-section-head">
                <h2 className="section-title">备选方案</h2>
                <span className="section-meta tabular">
                  {today.backups.length} 套
                  {backupLockHint ? ` · ${backupLockHint}` : ''}
                </span>
              </div>
              {garmentIndexLoading ? (
                <div className="today-backup-grid" aria-hidden="true">
                  {Array.from({ length: Math.min(today.backups.length, 2) }).map((_, index) => (
                    <div key={index} className="today-backup-card today-backup-card--skeleton">
                      <div className="skeleton today-backup-collage-skeleton" />
                      <div className="skeleton" style={{ height: 13, width: '70%' }} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="today-backup-grid">
                  {today.backups.map((b) => {
                    const backupCollage = buildOwnedCollageMembers(
                      b.itemIds,
                      garmentMap,
                      b.layoutMembers,
                    );
                    const items = JOINT_COLLAGE
                      ? backupCollage.items
                      : b.itemIds.map((id) => ({ id, garment: garmentMap.get(id) }));
                    const layoutMembers = JOINT_COLLAGE
                      ? backupCollage.layoutMembers
                      : b.layoutMembers;
                    const names = b.itemIds
                      .map((id) => garmentMap.get(id)?.name ?? '单品')
                      .join('、');
                    const swapPending = pendingKey === `swap-${b.id}`;
                    const disabled = pendingKey !== null || hasDirtyDraft || isWorn;
                    const imagePrompt = buildPlanOutfitImagePrompt(b, garmentMap);
                    return (
                      <div key={b.id} style={{ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 4 }}>
                      <button
                        type="button"
                        className="today-backup-card"
                        style={{ width: '100%', flex: 1 }}
                        disabled={disabled}
                        aria-label={`设为主选：${b.title}${
                          b.scene ? `，${b.scene}` : ''
                        }，含 ${names}`}
                        onClick={() => void handleSwapBackup(b, today.date)}
                      >
                        <OutfitCollage
                          items={items}
                          layoutMembers={layoutMembers}
                          variant="compact"
                          interactive={false}
                          onRefreshSignature={garmentsRefresh}
                        />
                        <span className="today-backup-body">
                          <span className="today-backup-title">{b.title}</span>
                          {swapPending ? (
                            <span className="today-backup-scene">切换中…</span>
                          ) : b.scene ? (
                            <span className="today-backup-scene">{b.scene}</span>
                          ) : null}
                        </span>
                      </button>
                      {imagePrompt ? (
                        <button type="button" className="tap-link" style={{ margin: 0, justifyContent: 'center', textAlign: 'center' }}
                          aria-label={`复制穿搭生图指令：${b.title}`}
                          onClick={() => void copyImagePrompt(imagePrompt)}>
                          复制穿搭生图指令
                        </button>
                      ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}

          {today.nextTrip ? (
            <button
              type="button"
              className="card"
              style={{ textAlign: 'left', width: '100%' }}
              onClick={() => onOpenPacking(today.nextTrip!.tripSlug)}
            >
              <div className="section-head" style={{ marginBottom: 6 }}>
                <div className="row">
                  <Luggage size={18} color="var(--color-primary)" aria-hidden="true" />
                  <h2 className="section-title">{today.nextTrip.title}</h2>
                </div>
                <ChevronRight size={18} color="var(--color-muted)" aria-hidden="true" />
              </div>
              <div className="section-meta tabular" style={{ marginBottom: 4 }}>
                {today.nextTrip.dates}
              </div>
              <div className="section-meta" style={{ marginBottom: 10 }}>
                {today.nextTrip.locationSummary}
              </div>
              <div className="row-between" style={{ marginBottom: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>打包进度</span>
                <span className="section-meta tabular">
                  {today.nextTrip.checked} / {today.nextTrip.total}
                </span>
              </div>
              <div
                className="trip-progress-track"
                role="progressbar"
                aria-label="打包进度"
                aria-valuemin={0}
                aria-valuemax={today.nextTrip.total}
                aria-valuenow={today.nextTrip.checked}
              >
                <div
                  className="trip-progress-fill"
                  style={{
                    transform: `scaleX(${
                      today.nextTrip.total > 0
                        ? today.nextTrip.checked / today.nextTrip.total
                        : 0
                    })`,
                  }}
                />
              </div>
            </button>
          ) : null}

          {today.latestPush ? (
            <section className="card" aria-label="最近一次早间推送">
              <div className="section-head">
                <div className="row">
                  <Sparkles size={17} color="var(--color-ai)" aria-hidden="true" />
                  <h2 className="section-title">{today.latestPush.title}</h2>
                </div>
                <span className="section-meta tabular">
                  {today.latestPush.at.slice(11, 16) || today.latestPush.at.slice(0, 10)}
                </span>
              </div>
              <p
                style={{
                  margin: '0 0 12px',
                  fontSize: 13,
                  color: 'var(--color-ink-secondary)',
                  lineHeight: 1.6,
                }}
              >
                {today.latestPush.text}
              </p>
              {today.latestPush.collageImage ? (
                <div style={{ maxWidth: 220, margin: '0 auto 12px' }}>
                  <SmartImage
                    image={today.latestPush.collageImage}
                    alt={today.latestPush.title}
                    onRefreshSignature={() => todayQuery.refetch()}
                  />
                </div>
              ) : null}
              {!today.primary && !today.worn && !isWorn && !hasDirtyDraft ? (
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={pendingKey !== null}
                  onClick={() => void handleAdoptPush()}
                >
                  {pendingKey === 'adopt-push' ? '采纳中…' : '采用为今日主计划'}
                </button>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>

      <OverlaySheet
        open={sheetOpen}
        title={sheetOpen ? selectedName : '更换单品'}
        onClose={closeSheet}
        footer={
          hasDirtyDraft ? (
            <>
              <button
                type="button"
                className="btn btn-soft"
                style={{ flex: 1 }}
                disabled={pendingKey !== null}
                onClick={handleRestoreDraft}
              >
                <RotateCcw size={15} />
                <span>还原</span>
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1.5 }}
                disabled={pendingKey !== null}
                onClick={() => void handleAdoptDraft()}
              >
                <Check size={16} />
                <span>{pendingKey === 'adopt' ? '采用中…' : '采用为今日主推'}</span>
              </button>
            </>
          ) : undefined
        }
      >
        {sheet && sheetSelectedId ? (
          <div className="stack">
            <section className="card-compact replace-current">
              <div className="replace-current-media">
                <SmartImage
                  image={selectedGarment ? pickPrimaryImage(selectedGarment.images) : null}
                  alt={selectedName}
                  onRefreshSignature={garmentsRefresh}
                />
              </div>
              <div className="replace-current-info">
                <div className="replace-current-name">{selectedName}</div>
                {selectedGarment ? (
                  <>
                    <div className="section-meta">
                      {getCategoryLabel(selectedGarment.category)}
                      {selectedGarment.subcategory
                        ? ` · ${getSubcategoryLabel(selectedGarment.subcategory)}`
                        : ''}
                    </div>
                    <ColorBadges colors={selectedGarment.colors} />
                  </>
                ) : (
                  <div className="section-meta">单品资料暂未载入</div>
                )}
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() => onOpenGarment(sheetSelectedId)}
                >
                  <span>查看完整详情</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            </section>

            {hasDirtyDraft ? (
              <div className="replace-draft-bar">
                <div className="section-meta">已换 {draftChangeCount} 件，尚未采用。</div>
                {adoptError ? (
                  <div className="info-banner error" role="alert">
                    <AlertCircle size={15} aria-hidden="true" />
                    <span>{adoptError}</span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {isWorn ? (
              <div className="info-banner warn">
                <span>今天已标记为已穿，请先取消已穿记录再更换单品。</span>
              </div>
            ) : (
              <section className="stack-sm">
                <div className="row-between">
                  <h3 className="replace-section-title">同类别可穿单品</h3>
                  <span className="section-meta">
                    {selectedGarment
                      ? `${getCategoryLabel(selectedGarment.category)} · 排除本套已有`
                      : ''}
                  </span>
                </div>
                {garmentIndexLoading ? (
                  <div className="replace-grid" aria-hidden="true">
                    {Array.from({ length: 3 }).map((_, index) => (
                      <div
                        key={index}
                        className="skeleton"
                        style={{ aspectRatio: '3 / 4', borderRadius: 14 }}
                      />
                    ))}
                  </div>
                ) : garmentsQuery.isError ? (
                  <ErrorBlock
                    message={
                      garmentsQuery.error instanceof Error
                        ? garmentsQuery.error.message
                        : '加载衣橱单品失败'
                    }
                    onRetry={() => void garmentsQuery.refetch()}
                  />
                ) : !selectedGarment ? (
                  <p className="replace-empty">暂时找不到这件单品的资料，请关闭后重试。</p>
                ) : candidates.length === 0 ? (
                  <p className="replace-empty">
                    衣橱里暂时没有其他可替换的{getCategoryLabel(selectedGarment.category)}单品。
                  </p>
                ) : (
                  <div className="replace-grid">
                    {candidates.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        className="replace-candidate"
                        disabled={pendingKey !== null}
                        aria-label={`用 ${g.name} 替换当前单品`}
                        onClick={() => handleReplace(sheet.index, g.id)}
                      >
                        <SmartImage
                          image={pickPrimaryImage(g.images)}
                          alt={g.name}
                          onRefreshSignature={garmentsRefresh}
                        />
                        <span className="replace-candidate-name">{g.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        ) : null}
      </OverlaySheet>
      </>}
    </div>
  );
}
