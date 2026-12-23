import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import {
  ActionError,
  type Garment,
  type PlanEntry,
} from '../contract';
import { formatDateWithWeekday, makeMutationId } from '../utils/helpers';
import { COMMON_PROMPTS } from '../utils/prompts';
import {
  ArrowLeftRight,
  Check,
  ChevronRight,
  Luggage,
  Sparkles,
  Sun,
  Undo2,
} from './Icons';
import {
  EmptyState,
  ErrorBlock,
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
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const todayQuery = useQuery({
    queryKey: ['today'],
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
    queryFn: () => dataSource.listGarments({ limit: 200 }),
  });

  const garmentMap = useMemo(() => {
    const map = new Map<string, Garment>();
    for (const g of garmentsQuery.data?.items ?? []) map.set(g.id, g);
    return map;
  }, [garmentsQuery.data]);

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
    const push = todayQuery.data?.latestPush;
    const date = todayQuery.data?.date;
    if (!push || !date) return;
    setPendingKey('adopt');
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
      <div className="stack">
        <div className="skeleton" style={{ height: 64, borderRadius: 18 }} />
        <div className="card">
          <div className="skeleton" style={{ height: 20, width: '40%', marginBottom: 12 }} />
          <div className="combo-thumbs four">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ aspectRatio: '3 / 4', borderRadius: 12 }} />
            ))}
          </div>
          <div className="skeleton" style={{ height: 44, marginTop: 14, borderRadius: 14 }} />
        </div>
      </div>
    );
  }

  if (todayQuery.isError) {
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
  const todayPrompt = COMMON_PROMPTS.find((p) => p.id === 'today')?.prompt;

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em' }} className="tabular">
            {dateLabel}
          </div>
          <div className="section-meta">{weekdayLabel}</div>
        </div>
        {today.weather ? (
          <div className="weather-strip" aria-label="今日天气">
            <div className="weather-left">
              <Sun size={18} color="var(--color-ai)" aria-hidden="true" />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {today.weather.city} · {today.weather.condition}
                </div>
                <div className="section-meta tabular">
                  {today.weather.minC}° / {today.weather.maxC}°C
                </div>
              </div>
            </div>
            <div className="weather-temp tabular">{today.weather.tempC}°</div>
          </div>
        ) : null}
      </div>

      <div className="today-hero-grid">
        <div className="stack">
          {activePlan ? (
            <section className="card" aria-label="今日主计划">
              <div className="section-head">
                <div>
                  <h2 className="section-title">{activePlan.title}</h2>
                  {activePlan.scene ? <div className="section-meta">{activePlan.scene}</div> : null}
                </div>
                <span className={`badge ${isWorn ? 'badge-success' : 'badge-primary'}`}>
                  {isWorn ? '今天已穿' : '今日主计划'}
                </span>
              </div>

              {activePlan.itemIds.length > 0 ? (
                <div className={`combo-thumbs ${activePlan.itemIds.length <= 4 ? 'four' : ''}`}>
                  {activePlan.itemIds.map((gid) => {
                    const g = garmentMap.get(gid);
                    return (
                      <button
                        key={gid}
                        type="button"
                        className="combo-thumb-btn"
                        onClick={() => onOpenGarment(gid)}
                      >
                        <SmartImage
                          image={g?.images[0]}
                          alt={g?.name ?? '单品'}
                          onRefreshSignature={() => garmentsQuery.refetch()}
                        />
                        <span className="combo-thumb-label">{g?.name ?? '查看单品'}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              <div className="row" style={{ marginTop: 14 }}>
                {isWorn ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ flex: 1 }}
                    disabled={pendingKey !== null}
                    onClick={() => void handleCancelWorn(activePlan)}
                  >
                    <Undo2 size={16} />
                    <span>{pendingKey === 'worn' ? '提交中…' : '取消已穿'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-success"
                    style={{ flex: 1 }}
                    disabled={pendingKey !== null}
                    onClick={() => void handleMarkWorn(activePlan)}
                  >
                    <Check size={16} />
                    <span>{pendingKey === 'worn' ? '提交中…' : '标记今天已穿'}</span>
                  </button>
                )}
                {today.backups.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-soft"
                    disabled={pendingKey !== null}
                    onClick={() => void handleSwapBackup(today.backups[0], today.date)}
                  >
                    <ArrowLeftRight size={16} />
                    <span>{pendingKey?.startsWith('swap-') ? '切换中…' : '换备选'}</span>
                  </button>
                ) : null}
              </div>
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

          {today.backups.length > 0 ? (
            <section className="card" aria-label="备选方案">
              <div className="section-head">
                <h2 className="section-title">备选方案</h2>
                <span className="section-meta tabular">{today.backups.length} 套</span>
              </div>
              <div className="backup-list">
                {today.backups.map((b) => (
                  <div key={b.id} className="backup-row">
                    <div className="row" style={{ minWidth: 0, flex: 1 }}>
                      <div className="backup-thumbs">
                        {b.itemIds.slice(0, 2).map((gid) => {
                          const g = garmentMap.get(gid);
                          return (
                            <SmartImage key={gid} image={g?.images[0]} alt={g?.name ?? '单品'} />
                          );
                        })}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {b.title}
                        </div>
                        {b.scene ? <div className="section-meta">{b.scene}</div> : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={pendingKey !== null}
                      onClick={() => void handleSwapBackup(b, today.date)}
                    >
                      {pendingKey === `swap-${b.id}` ? '切换中…' : '设为主选'}
                    </button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <div className="stack">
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
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-ink-secondary)', lineHeight: 1.6 }}>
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
              {!today.primary && !today.worn ? (
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={pendingKey !== null}
                  onClick={() => void handleAdoptPush()}
                >
                  {pendingKey === 'adopt' ? '采纳中…' : '采用为今日主计划'}
                </button>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
