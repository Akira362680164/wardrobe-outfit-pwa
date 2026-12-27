import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionError,
  getPrimaryImage,
  type Garment,
  type OutfitSource,
  type PackingList,
  type PackingListItem,
  type PlanEntry,
  type SavedOutfit,
} from '../contract';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import {
  copyText,
  currentYearMonth,
  formatDateWithWeekday,
  makeMutationId,
  todayIsoDate,
} from '../utils/helpers';
import { buildOutfitImagePrompt, buildPlanForDatePrompt } from '../utils/prompts';
import { readClosetPages } from '../utils/closetCounts';
import { diffOutfitFields } from '../utils/revisionConflict';
import { buildOwnedCollageMembers } from '../utils/collageMembers';
import { SavedOutfitFlatLay } from './SavedOutfitFlatLay';
import { JOINT_COLLAGE, OutfitCollage } from './OutfitCollage';
import {
  ArrowLeft,
  ArrowLeftRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Luggage,
  Sparkles,
  Trash2,
  Undo2,
} from './Icons';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  OverlaySheet,
  SkeletonGrid,
  SlidingSegments,
  SmartImage,
} from './UiPrimitives';

export type OutfitSubTab = 'saved' | 'plans' | 'packing';

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function buildCalendarDays(ym: string): Array<string | null> {
  const [y, m] = ym.split('-').map(Number);
  const firstDay = new Date(y, m - 1, 1);
  const totalDays = new Date(y, m, 0).getDate();
  // Monday first
  const offset = (firstDay.getDay() + 6) % 7;
  const cells: Array<string | null> = [];
  for (let i = 0; i < offset; i += 1) cells.push(null);
  for (let d = 1; d <= totalDays; d += 1) {
    cells.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return cells;
}

export function OutfitsView({
  initialSubTab,
  initialTripSlug,
  onClearInitialTrip,
  onOpenGarment,
  onToast,
  onRecordVersion,
  onDisconnected,
}: {
  initialSubTab?: OutfitSubTab;
  initialTripSlug?: string | null;
  onClearInitialTrip?: () => void;
  onOpenGarment: (id: string) => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onRecordVersion: (version: number) => void;
  onDisconnected: () => void;
}) {
  const qc = useQueryClient();
  const [subTab, setSubTab] = useState<OutfitSubTab>(initialSubTab ?? 'saved');
  const [sourceFilter, setSourceFilter] = useState<'all' | OutfitSource>('all');
  const [selectedOutfitId, setSelectedOutfitId] = useState<string | null>(null);
  const [showSavedCover, setShowSavedCover] = useState(false);
  const [editOutfitName, setEditOutfitName] = useState('');
  const [editOutfitScene, setEditOutfitScene] = useState('');
  const [editOutfitBase, setEditOutfitBase] = useState<{ name: string; scene: string; revision: number } | null>(null);
  const [editOutfitDirty, setEditOutfitDirty] = useState(false);
  const [outfitConflict, setOutfitConflict] = useState<SavedOutfit | null>(null);
  const saveOutfitMutRef = useRef<{ sig: string; id: string } | null>(null);
  const [outfitConfirmDel, setOutfitConfirmDel] = useState(false);

  const [month, setMonth] = useState(() => currentYearMonth());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [confirmRemovePlan, setConfirmRemovePlan] = useState<PlanEntry | null>(null);

  const [activeTripSlug, setActiveTripSlug] = useState<string | null>(initialTripSlug ?? null);
  const [groupMode, setGroupMode] = useState<'day' | 'category'>('day');
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (initialTripSlug) {
      setSubTab('packing');
      setActiveTripSlug(initialTripSlug);
      onClearInitialTrip?.();
    }
  }, [initialTripSlug, onClearInitialTrip]);

  const garmentsQuery = useQuery({
    queryKey: ['garments', 'all-index'],
    queryFn: () => readClosetPages(dataSource),
  });

  const outfitsQuery = useQuery({
    queryKey: ['outfits', sourceFilter],
    enabled: subTab === 'saved',
    queryFn: async () => {
      try {
        return await dataSource.listOutfits({ source: sourceFilter });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const outfitDetailQuery = useQuery({
    queryKey: ['outfit', selectedOutfitId],
    enabled: Boolean(selectedOutfitId),
    queryFn: async () => {
      try {
        return await dataSource.getOutfit({ id: selectedOutfitId! });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  // The existing fast 200-member index is only a cache, not a wardrobe limit.
  // Read exact missing ids through the same owner-scoped action, in small
  // batches. Archived/missing records remain honest placeholders.
  const missingMemberIds = useMemo(() => {
    const known = new Set(garmentsQuery.data?.items.map(g => g.id) ?? []);
    const all = new Set([
      ...(subTab === 'saved' ? outfitsQuery.data?.items.flatMap(o => o.itemIds) ?? [] : []),
      ...(outfitDetailQuery.data?.itemIds ?? []),
    ]);
    return [...all].filter(id => !known.has(id)).sort();
  }, [garmentsQuery.data, outfitsQuery.data, outfitDetailQuery.data, subTab]);
  const missingMembersQuery = useQuery({
    queryKey: ['garments', 'saved-outfit-members', missingMemberIds],
    enabled: garmentsQuery.isSuccess && missingMemberIds.length > 0,
    queryFn: async () => {
      const result: Garment[] = [];
      for (let i = 0; i < missingMemberIds.length; i += 4) {
        const batch = await Promise.all(missingMemberIds.slice(i, i + 4).map(async id => {
          try { return await dataSource.getGarment({ id }); }
          catch (err) {
            if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
            if (err instanceof ActionError && err.code === 'not_found') return null;
            throw err;
          }
        }));
        result.push(...batch.filter((g): g is Garment => Boolean(g)));
      }
      return result;
    },
  });
  const garmentMap = useMemo(() => {
    const map = new Map<string, Garment>();
    for (const g of garmentsQuery.data?.items ?? []) map.set(g.id, g);
    for (const g of missingMembersQuery.data ?? []) map.set(g.id, g);
    return map;
  }, [garmentsQuery.data, missingMembersQuery.data]);
  const resolvingMembers = garmentsQuery.isLoading || (missingMemberIds.length > 0 && missingMembersQuery.isLoading);
  const outfitImagePrompt = outfitDetailQuery.data
    ? buildOutfitImagePrompt(outfitDetailQuery.data, garmentMap)
    : null;
  const copyOutfitImagePrompt = async (prompt: string) => {
    const ok = await copyText(prompt);
    onToast(ok ? '穿搭生图指令已复制，回 AI 对话粘贴即可' : '复制失败，请重试', ok ? 'success' : 'warn');
  };
  useEffect(() => {
    setShowSavedCover(false);
    setEditOutfitBase(null);
    setEditOutfitDirty(false);
    setOutfitConflict(null);
    saveOutfitMutRef.current = null;
  }, [selectedOutfitId]);

  useEffect(() => {
    if (outfitDetailQuery.data && !editOutfitDirty && !outfitConflict) {
      setEditOutfitName(outfitDetailQuery.data.name);
      setEditOutfitScene(outfitDetailQuery.data.scene);
      setEditOutfitBase({
        name: outfitDetailQuery.data.name,
        scene: outfitDetailQuery.data.scene,
        revision: outfitDetailQuery.data.revision,
      });
    }
  }, [outfitDetailQuery.data, editOutfitDirty, outfitConflict]);

  const plansQuery = useQuery({
    queryKey: ['plans', month],
    enabled: subTab === 'plans',
    queryFn: async () => {
      try {
        return await dataSource.listPlans({ month });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const packingQuery = useQuery({
    queryKey: ['packing'],
    enabled: subTab === 'packing',
    queryFn: async () => {
      try {
        return await dataSource.listPackingLists();
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const handleActionError = async (err: unknown) => {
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

  const handleSaveOutfit = async (outfit: SavedOutfit) => {
    if (!editOutfitName.trim()) {
      onToast('搭配名称不能为空', 'warn');
      return;
    }
    const baseRev = editOutfitBase?.revision ?? outfit.revision;
    const payloadPatch = { name: editOutfitName.trim(), scene: editOutfitScene.trim() };
    const sig = JSON.stringify({ id: outfit.id, rev: baseRev, patch: payloadPatch });
    if (!saveOutfitMutRef.current || saveOutfitMutRef.current.sig !== sig) {
      saveOutfitMutRef.current = { sig, id: makeMutationId('out-upd') };
    }
    setPendingKey('save-outfit');
    try {
      const res = await dataSource.updateOutfit({
        id: outfit.id,
        expectedRevision: baseRev,
        clientMutationId: saveOutfitMutRef.current.id,
        patch: payloadPatch,
      });
      saveOutfitMutRef.current = null;
      setEditOutfitDirty(false);
      setOutfitConflict(null);
      setEditOutfitBase({ name: res.item.name, scene: res.item.scene, revision: res.item.revision });
      qc.setQueryData(['outfit', outfit.id], res.item);
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['outfits'] });
      onToast('已保存搭配信息', 'success');
    } catch (err) {
      if (err instanceof ActionError && err.code === 'revision_conflict') {
        saveOutfitMutRef.current = null;
        let latest = err.current as SavedOutfit | undefined;
        if (latest) {
          qc.setQueryData(['outfit', outfit.id], latest);
        } else {
          const refetched = await outfitDetailQuery.refetch();
          latest = refetched.data;
        }
        await qc.invalidateQueries({ queryKey: ['outfits'] });
        if (latest) setOutfitConflict(latest);
        onToast('搭配已被更新，已保留你的草稿', 'warn');
        return;
      }
      if (err instanceof ActionError && err.code === 'mutation_conflict') {
        saveOutfitMutRef.current = null;
      }
      await handleActionError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const handleDeleteOutfit = async (outfit: SavedOutfit) => {
    setPendingKey('del-outfit');
    try {
      const res = await dataSource.deleteOutfit({
        id: outfit.id,
        expectedRevision: outfit.revision,
        clientMutationId: makeMutationId('out-del'),
      });
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['outfits'] });
      setOutfitConfirmDel(false);
      setSelectedOutfitId(null);
      onToast(`已删除「${outfit.name}」`, 'success');
    } catch (err) {
      setOutfitConfirmDel(false);
      await handleActionError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const plansByDate = useMemo(() => {
    const map = new Map<string, PlanEntry[]>();
    for (const p of plansQuery.data?.items ?? []) {
      const arr = map.get(p.date) ?? [];
      arr.push(p);
      map.set(p.date, arr);
    }
    return map;
  }, [plansQuery.data]);

  const calendarCells = useMemo(() => buildCalendarDays(month), [month]);
  const todayStr = todayIsoDate();
  const selectedDayPlans = selectedDate ? plansByDate.get(selectedDate) ?? [] : [];
  const selectedPrimary = selectedDayPlans.find((p) => p.role === 'primary') ?? null;
  const selectedBackups = selectedDayPlans.filter((p) => p.role === 'backup');
  const selectedPrimaryCollage = buildOwnedCollageMembers(
    selectedPrimary?.itemIds ?? [],
    garmentMap,
    selectedPrimary?.layoutMembers,
  );

  const handleTogglePacking = async (list: PackingList, item: PackingListItem) => {
    setPendingKey(`pk-${item.id}`);
    try {
      const res = await dataSource.togglePackingItem({
        tripSlug: list.tripSlug,
        itemId: item.id,
        checked: !item.checked,
        expectedRevision: list.revision,
        clientMutationId: makeMutationId('pk-toggle'),
      });
      onRecordVersion(res.syncVersion);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['packing'] }),
        qc.invalidateQueries({ queryKey: ['today'] }),
      ]);
    } catch (err) {
      await handleActionError(err);
    } finally {
      setPendingKey(null);
    }
  };

  const activeTrip = useMemo(() => {
    const items = packingQuery.data?.items ?? [];
    if (!activeTripSlug) return null;
    return items.find((t) => t.tripSlug === activeTripSlug) ?? null;
  }, [packingQuery.data, activeTripSlug]);

  const groupedPacking = useMemo(() => {
    if (!activeTrip) return [];
    const map = new Map<string, PackingListItem[]>();
    for (const item of activeTrip.items) {
      const key =
        groupMode === 'day'
          ? item.day || '通用'
          : item.category || '其他';
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [activeTrip, groupMode]);

  return (
    <div className="stack">
      <SlidingSegments
        ariaLabel="搭配子栏目"
        value={subTab}
        onChange={(next) => {
          setSubTab(next);
          if (next !== 'packing') setActiveTripSlug(null);
        }}
        options={[
          { value: 'saved', label: '我的套装' },
          { value: 'plans', label: '穿搭日历' },
          { value: 'packing', label: '旅行打包' },
        ]}
      />

      {subTab === 'saved' ? (
        <div className="stack">
          <div className="chip-row">
            {(
              [
                { value: 'all', label: '全部' },
                { value: 'ai_generated', label: 'AI 生成' },
                { value: 'real_photo', label: '实拍' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`chip ${sourceFilter === opt.value ? 'selected' : ''}`}
                onClick={() => setSourceFilter(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {outfitsQuery.isLoading ? (
            <SkeletonGrid count={4} />
          ) : outfitsQuery.isError ? (
            <ErrorBlock
              message={outfitsQuery.error instanceof Error ? outfitsQuery.error.message : '加载搭配失败'}
              onRetry={() => void outfitsQuery.refetch()}
            />
          ) : outfitsQuery.data && outfitsQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Sparkles size={22} />}
              title="还没有收藏搭配"
              description="在对话里生成喜欢的搭配或上传实拍，确认收藏后会出现在这里。"
            />
          ) : (
            <div className="saved-outfits-list">
              {outfitsQuery.data?.items.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className="saved-outfit-card"
                  onClick={() => { setShowSavedCover(false); setSelectedOutfitId(o.id); }}
                >
                  <div className="saved-outfit-heading">
                    <h2 className="saved-outfit-title">{o.name}</h2>
                    <ChevronRight size={16} aria-hidden="true" className="saved-outfit-chevron" />
                  </div>
                  <SavedOutfitFlatLay itemIds={o.itemIds} layoutMembers={o.layoutMembers} garmentMap={garmentMap} resolving={resolvingMembers} firstBoardOnly
                    onRefreshSignature={() => { void garmentsQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined); if (missingMemberIds.length) void missingMembersQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined); }} />
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {subTab === 'plans' ? (
        <div className="stack">
          {plansQuery.isLoading ? (
            <div className="card">
              <div className="skeleton" style={{ height: 280, borderRadius: 18 }} />
            </div>
          ) : plansQuery.isError ? (
            <ErrorBlock
              message={plansQuery.error instanceof Error ? plansQuery.error.message : '加载月历计划失败'}
              onRetry={() => void plansQuery.refetch()}
            />
          ) : (
            <section className="card" aria-label="月历穿搭计划">
              <div className="calendar-header">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="上个月"
                  onClick={() => setMonth((m) => shiftMonth(m, -1))}
                >
                  <ChevronLeft size={18} />
                </button>
                <div style={{ fontSize: 16, fontWeight: 700 }} className="tabular">
                  {month.replace('-', ' 年 ')} 月
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="下个月"
                  onClick={() => setMonth((m) => shiftMonth(m, 1))}
                >
                  <ChevronRight size={18} />
                </button>
              </div>

              <div className="calendar-weekdays">
                {['一', '二', '三', '四', '五', '六', '日'].map((wd) => (
                  <div key={wd} className="calendar-weekday">
                    {wd}
                  </div>
                ))}
              </div>

              <div className="calendar-grid">
                {calendarCells.map((dateStr, idx) => {
                  if (!dateStr) return <div key={`empty-${idx}`} />;
                  const dayPlans = plansByDate.get(dateStr) ?? [];
                  const hasWorn = dayPlans.some((p) => p.status === 'worn');
                  const hasPrimary = dayPlans.some((p) => p.role === 'primary' && p.status !== 'worn');
                  const hasBackup = dayPlans.some((p) => p.role === 'backup');
                  const statusParts: string[] = [];
                  if (hasWorn) statusParts.push('已穿');
                  if (hasPrimary) statusParts.push('主计划');
                  if (hasBackup) statusParts.push('有备选');
                  const { dateLabel } = formatDateWithWeekday(dateStr);
                  const ariaLabel = statusParts.length > 0
                    ? `${dateLabel}，${statusParts.join('、')}`
                    : `${dateLabel}，暂无计划`;
                  return (
                    <button
                      key={dateStr}
                      type="button"
                      aria-label={ariaLabel}
                      className={`calendar-day tabular ${dateStr === todayStr ? 'today' : ''} ${
                        selectedDate === dateStr ? 'selected' : ''
                      }`}
                      onClick={() => setSelectedDate(dateStr)}
                    >
                      <span>{Number(dateStr.slice(8, 10))}</span>
                      <span className="calendar-dots">
                        {hasWorn ? <span className="cal-dot worn" /> : null}
                        {hasPrimary ? <span className="cal-dot primary" /> : null}
                        {hasBackup ? <span className="cal-dot backup" /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="row" style={{ justifyContent: 'center', marginTop: 12, gap: 14 }}>
                <span className="row section-meta">
                  <span className="cal-dot primary" /> 主计划
                </span>
                <span className="row section-meta">
                  <span className="cal-dot worn" /> 已穿
                </span>
                <span className="row section-meta">
                  <span className="cal-dot backup" /> 备选
                </span>
              </div>
            </section>
          )}
        </div>
      ) : null}

      {subTab === 'packing' ? (
        <div className="stack">
          {packingQuery.isLoading ? (
            <div className="stack">
              <div className="skeleton" style={{ height: 96, borderRadius: 24 }} />
              <div className="skeleton" style={{ height: 96, borderRadius: 24 }} />
            </div>
          ) : packingQuery.isError ? (
            <ErrorBlock
              message={packingQuery.error instanceof Error ? packingQuery.error.message : '加载打包清单失败'}
              onRetry={() => void packingQuery.refetch()}
            />
          ) : activeTrip ? (
            <div className="stack">
              <div className="row-between">
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() => setActiveTripSlug(null)}
                >
                  <ArrowLeft size={15} />
                  <span>返回行程列表</span>
                </button>
                <span className="section-meta tabular">
                  已完成 {activeTrip.items.filter((i) => i.checked).length} / {activeTrip.items.length}
                </span>
              </div>

              <section className="card">
                <h2 className="section-title" style={{ marginBottom: 4 }}>{activeTrip.title}</h2>
                <div className="section-meta tabular" style={{ marginBottom: 4 }}>{activeTrip.dates}</div>
                <div className="section-meta" style={{ marginBottom: 12 }}>{activeTrip.locationSummary}</div>
                <div
                  className="trip-progress-track"
                  role="progressbar"
                  aria-label="打包进度"
                  aria-valuemin={0}
                  aria-valuemax={activeTrip.items.length}
                  aria-valuenow={activeTrip.items.filter((i) => i.checked).length}
                >
                  <div
                    className="trip-progress-fill"
                    style={{
                      transform: `scaleX(${
                        activeTrip.items.length > 0
                          ? activeTrip.items.filter((i) => i.checked).length / activeTrip.items.length
                          : 0
                      })`,
                    }}
                  />
                </div>
              </section>

              <SlidingSegments
                ariaLabel="清单分组方式"
                value={groupMode}
                onChange={setGroupMode}
                options={[
                  { value: 'day', label: '按天分组' },
                  { value: 'category', label: '按分类分组' },
                ]}
              />

              {groupedPacking.map(([groupTitle, items]) => (
                <section key={groupTitle} className="stack-sm">
                  <div className="row-between" style={{ padding: '0 4px' }}>
                    <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>{groupTitle}</h3>
                    <span className="section-meta tabular">
                      {items.filter((i) => i.checked).length}/{items.length}
                    </span>
                  </div>
                  <div className="packing-group">
                    {items.map((item) => {
                      const g = item.garmentId ? garmentMap.get(item.garmentId) : undefined;
                      const isPending = pendingKey === `pk-${item.id}`;
                      return (
                        <div key={item.id} className={`packing-row ${item.checked ? 'checked' : ''}`}>
                          <button
                            type="button"
                            className="packing-check-hit"
                            aria-label={item.checked ? `取消勾选 ${item.label}` : `勾选 ${item.label}`}
                            aria-pressed={item.checked}
                            disabled={pendingKey !== null}
                            onClick={() => void handleTogglePacking(activeTrip, item)}
                          >
                            <span className={`packing-check ${item.checked ? 'checked' : ''}`}>
                              {item.checked ? <Check size={14} /> : null}
                            </span>
                          </button>
                          {g ? (
                            <button
                              type="button"
                              className="packing-thumb"
                              onClick={() => onOpenGarment(g.id)}
                              aria-label={`查看 ${g.name}`}
                            >
                              <SmartImage image={getPrimaryImage(g.images)} alt={g.name} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            style={{ flex: 1, textAlign: 'left', minWidth: 0 }}
                            disabled={pendingKey !== null}
                            onClick={() => void handleTogglePacking(activeTrip, item)}
                          >
                            <div className={`packing-label ${item.checked ? 'checked' : ''}`}>
                              {item.label}
                              {isPending ? ' …' : ''}
                            </div>
                            {groupMode === 'day' && item.category ? (
                              <div className="section-meta">{item.category}</div>
                            ) : groupMode === 'category' && item.day ? (
                              <div className="section-meta">{item.day}</div>
                            ) : null}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : packingQuery.data && packingQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Luggage size={22} />}
              title="还没有行程打包清单"
              description="在对话里结合你的行程生成打包清单，勾选进度会自动同步。"
            />
          ) : (
            <div className="stack">
              {packingQuery.data?.items.map((list) => {
                const done = list.items.filter((i) => i.checked).length;
                const total = list.items.length;
                return (
                  <button
                    key={list.tripSlug}
                    type="button"
                    className="card"
                    style={{ textAlign: 'left', width: '100%' }}
                    onClick={() => setActiveTripSlug(list.tripSlug)}
                  >
                    <div className="section-head" style={{ marginBottom: 6 }}>
                      <div className="row">
                        <Luggage size={18} color="var(--color-primary)" />
                        <h2 className="section-title">{list.title}</h2>
                      </div>
                      <ChevronRight size={18} color="var(--color-muted)" />
                    </div>
                    <div className="section-meta tabular" style={{ marginBottom: 4 }}>{list.dates}</div>
                    <div className="section-meta" style={{ marginBottom: 10 }}>{list.locationSummary}</div>
                    <div className="row-between" style={{ marginBottom: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>已完成</span>
                      <span className="section-meta tabular">
                        {done} / {total}
                      </span>
                    </div>
                    <div
                      className="trip-progress-track"
                      role="progressbar"
                      aria-label="打包进度"
                      aria-valuemin={0}
                      aria-valuemax={total}
                      aria-valuenow={done}
                    >
                      <div
                        className="trip-progress-fill"
                        style={{ transform: `scaleX(${total > 0 ? done / total : 0})` }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* Outfit Detail Sheet */}
      <OverlaySheet
        open={Boolean(selectedOutfitId)}
        fullscreen
        title={outfitDetailQuery.data?.name ?? '搭配详情'}
        onClose={() => setSelectedOutfitId(null)}
        leftSlot={
          <button type="button" className="icon-btn" aria-label="返回" onClick={() => setSelectedOutfitId(null)}>
            <ArrowLeft size={18} />
          </button>
        }
        footer={
          outfitDetailQuery.data ? (
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={pendingKey !== null}
              onClick={() => void handleSaveOutfit(outfitDetailQuery.data!)}
            >
              {pendingKey === 'save-outfit' ? '保存中…' : '保存名称与场景'}
            </button>
          ) : undefined
        }
      >
        {outfitDetailQuery.isLoading ? (
          <div className="skeleton" style={{ aspectRatio: '3 / 4', maxWidth: 300, margin: '0 auto', borderRadius: 22 }} />
        ) : outfitDetailQuery.isError ? (
          <ErrorBlock
            message={outfitDetailQuery.error instanceof Error ? outfitDetailQuery.error.message : '加载搭配详情失败'}
            onRetry={() => void outfitDetailQuery.refetch()}
          />
        ) : outfitDetailQuery.data ? (
          <div className="detail-split">
            <section className="saved-outfit-detail-media">
              <div className="row-between">
                <h3 className="section-title">{showSavedCover ? '原保存封面' : '真实单品拼贴'}</h3>
                {outfitDetailQuery.data.coverImage ? (
                  <button type="button" className="tap-link" onClick={() => setShowSavedCover(value => !value)}>
                    {showSavedCover ? '回到单品拼贴' : '查看原保存封面'}
                  </button>
                ) : null}
              </div>
              {showSavedCover && outfitDetailQuery.data.coverImage ? (
                <div className="saved-outfit-original-cover">
                  <SmartImage image={outfitDetailQuery.data.coverImage} alt={`${outfitDetailQuery.data.name} 原保存封面`} variant="original"
                    onRefreshSignature={() => outfitDetailQuery.refetch()}>
                    <span className={`media-corner-badge ${outfitDetailQuery.data.source === 'ai_generated' ? 'ai' : 'success'}`}>
                      {outfitDetailQuery.data.source === 'ai_generated' ? 'AI 来源' : '实拍来源'}
                    </span>
                  </SmartImage>
                </div>
              ) : <SavedOutfitFlatLay itemIds={outfitDetailQuery.data.itemIds} layoutMembers={outfitDetailQuery.data.layoutMembers} garmentMap={garmentMap} resolving={resolvingMembers}
                onRefreshSignature={() => { void garmentsQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined); if (missingMemberIds.length) void missingMembersQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined); }} />}
              {outfitImagePrompt ? (
                <button type="button" className="tap-link" style={{ margin: 0, width: '100%', justifyContent: 'center' }}
                  onClick={() => void copyOutfitImagePrompt(outfitImagePrompt)}>
                  复制穿搭生图指令
                </button>
              ) : null}
            </section>

            <div className="stack">
            <div className="card-compact stack">
              {outfitConflict && editOutfitBase ? (
                <div className="stack-sm" role="alert" style={{ paddingBottom: 8, borderBottom: '1px solid var(--color-line)' }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>
                    检测到并发更新（基线 v{editOutfitBase.revision} → 最新 v{outfitConflict.revision}）
                  </div>
                  <div className="muted-note">
                    {(() => {
                      const changed = diffOutfitFields(editOutfitBase, outfitConflict);
                      return changed.length > 0 ? `服务端已改动：${changed.join('、')}` : '服务端修订号已前进';
                    })()}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setEditOutfitBase({
                          name: outfitConflict.name,
                          scene: outfitConflict.scene,
                          revision: outfitConflict.revision,
                        });
                        setOutfitConflict(null);
                        saveOutfitMutRef.current = null;
                      }}
                    >
                      保留草稿，基于 v{outfitConflict.revision} 重试
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setEditOutfitName(outfitConflict.name);
                        setEditOutfitScene(outfitConflict.scene);
                        setEditOutfitBase({
                          name: outfitConflict.name,
                          scene: outfitConflict.scene,
                          revision: outfitConflict.revision,
                        });
                        setEditOutfitDirty(false);
                        setOutfitConflict(null);
                        saveOutfitMutRef.current = null;
                      }}
                    >
                      放弃草稿，采用新版
                    </button>
                  </div>
                </div>
              ) : null}
              <div className="row-between section-meta">
                <span>来源</span><span>{outfitDetailQuery.data.source === 'ai_generated' ? 'AI 生成' : '实拍'}</span>
              </div>
              <label className="form-field">
                <span className="form-label">搭配名称</span>
                <input
                  type="text"
                  className="text-input"
                  value={editOutfitName}
                  onChange={(e) => {
                    setEditOutfitName(e.target.value);
                    setEditOutfitDirty(true);
                  }}
                />
              </label>
              <label className="form-field">
                <span className="form-label">适用场景</span>
                <input
                  type="text"
                  className="text-input"
                  value={editOutfitScene}
                  onChange={(e) => {
                    setEditOutfitScene(e.target.value);
                    setEditOutfitDirty(true);
                  }}
                  placeholder="例如：工作日通勤 / 周末约会"
                />
              </label>
            </div>

            <section className="card-compact stack-sm">
              <div className="row-between">
                <span style={{ fontSize: 15, fontWeight: 700 }}>包含单品</span>
                <span className="section-meta tabular">{outfitDetailQuery.data.itemIds.length} 件</span>
              </div>
              <div className="combo-thumbs four">
                {outfitDetailQuery.data.itemIds.map((gid) => {
                  const g = garmentMap.get(gid);
                  return (
                    <button
                      key={gid}
                      type="button"
                      className="combo-thumb-btn"
                      onClick={() => onOpenGarment(gid)}
                    >
                      <SmartImage image={getPrimaryImage(g?.images)} alt={g?.name ?? '单品'} />
                      <span className="combo-thumb-label">{g?.name ?? '查看单品'}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div style={{ textAlign: 'center' }}>
              <button
                type="button"
                className="btn-danger-text"
                onClick={() => setOutfitConfirmDel(true)}
              >
                <Trash2 size={15} />
                <span>删除这套搭配</span>
              </button>
            </div>
            </div>
          </div>
        ) : null}
      </OverlaySheet>

      <ConfirmDialog
        open={outfitConfirmDel}
        title="删除这套搭配？"
        description="删除后不会删除里面的单品，但收藏记录无法恢复。"
        confirmLabel="确认删除"
        danger
        pending={pendingKey === 'del-outfit'}
        onCancel={() => setOutfitConfirmDel(false)}
        onConfirm={() => {
          if (outfitDetailQuery.data) void handleDeleteOutfit(outfitDetailQuery.data);
        }}
      />

      {/* Calendar Day Plan Sheet */}
      <OverlaySheet
        open={Boolean(selectedDate)}
        title={selectedDate ? `${formatDateWithWeekday(selectedDate).dateLabel} 穿搭计划` : '当日计划'}
        onClose={() => setSelectedDate(null)}
      >
        {selectedDate && selectedDayPlans.length === 0 ? (
          <EmptyState
            icon={<CalendarDays size={22} />}
            title="这天还没有计划"
            description="在对话里告诉我这天的行程或天气，就能生成并安排穿搭。"
            promptToCopy={buildPlanForDatePrompt(selectedDate)}
            promptLabel="复制指令：安排这天"
            onCopied={(msg, ok) => onToast(msg, ok ? 'success' : 'warn')}
          />
        ) : (
          <div className="stack">
            {selectedPrimary ? (
              <section className="card-compact stack">
                <div className="row-between">
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{selectedPrimary.title}</div>
                    {selectedPrimary.scene ? (
                      <div className="section-meta">{selectedPrimary.scene}</div>
                    ) : null}
                  </div>
                  <span
                    className={`badge ${
                      selectedPrimary.status === 'worn' ? 'badge-success' : 'badge-primary'
                    }`}
                  >
                    {selectedPrimary.status === 'worn' ? '已穿' : '主计划'}
                  </span>
                </div>
                {JOINT_COLLAGE && selectedPrimaryCollage.items.length > 0 ? (
                  <div className="plan-detail-collage">
                    <OutfitCollage
                      items={selectedPrimaryCollage.items}
                      layoutMembers={selectedPrimaryCollage.layoutMembers}
                      variant="main"
                      interactive={false}
                      ariaLabel={`${selectedPrimary.title} 单品拼贴`}
                      onRefreshSignature={() => {
                        void garmentsQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined);
                        if (missingMemberIds.length) void missingMembersQuery.refetch(JOINT_COLLAGE ? { cancelRefetch: false } : undefined);
                      }}
                    />
                  </div>
                ) : null}
                <div className="combo-thumbs four">
                  {selectedPrimary.itemIds.map((gid) => {
                    const g = garmentMap.get(gid);
                    return (
                      <button
                        key={gid}
                        type="button"
                        className="combo-thumb-btn"
                        onClick={() => onOpenGarment(gid)}
                      >
                        <SmartImage image={getPrimaryImage(g?.images)} alt={g?.name ?? '单品'} />
                        <span className="combo-thumb-label">{g?.name ?? '单品'}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="row">
                  {selectedPrimary.status === 'worn' ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ flex: 1 }}
                      disabled={pendingKey !== null}
                      onClick={async () => {
                        setPendingKey('cal-unworn');
                        try {
                          const res = await dataSource.cancelWorn({
                            date: selectedPrimary.date,
                            planId: selectedPrimary.id,
                            expectedRevision: selectedPrimary.revision,
                            clientMutationId: makeMutationId('cal-unworn'),
                          });
                          onRecordVersion(res.syncVersion);
                          await invalidateAllWardrobeQueries(qc);
                          onToast('已取消已穿记录', 'info');
                        } catch (err) {
                          await handleActionError(err);
                        } finally {
                          setPendingKey(null);
                        }
                      }}
                    >
                      <Undo2 size={14} />
                      <span>取消已穿</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-success btn-sm"
                      style={{ flex: 1 }}
                      disabled={pendingKey !== null}
                      onClick={async () => {
                        setPendingKey('cal-worn');
                        try {
                          const res = await dataSource.markWorn({
                            date: selectedPrimary.date,
                            planId: selectedPrimary.id,
                            expectedRevision: selectedPrimary.revision,
                            clientMutationId: makeMutationId('cal-worn'),
                          });
                          onRecordVersion(res.syncVersion);
                          await invalidateAllWardrobeQueries(qc);
                          onToast('已标记为已穿', 'success');
                        } catch (err) {
                          await handleActionError(err);
                        } finally {
                          setPendingKey(null);
                        }
                      }}
                    >
                      <Check size={14} />
                      <span>标记已穿</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    disabled={pendingKey !== null || selectedPrimary.status === 'worn'}
                    title={selectedPrimary.status === 'worn' ? '已穿计划请先取消实际穿着' : undefined}
                    onClick={() => setConfirmRemovePlan(selectedPrimary)}
                  >
                    <Trash2 size={14} />
                    <span>移除</span>
                  </button>
                </div>
                {selectedPrimary.status === 'worn' ? (
                  <div className="muted-note">已穿计划请先「取消已穿」，再执行移除。</div>
                ) : null}
              </section>
            ) : null}

            {selectedBackups.length > 0 ? (
              <section className="stack-sm">
                <div className="section-meta" style={{ fontWeight: 600 }}>备选方案</div>
                {selectedBackups.map((b) => (
                  <div key={b.id} className="backup-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{b.title}</div>
                      {b.scene ? <div className="section-meta">{b.scene}</div> : null}
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={pendingKey !== null}
                        onClick={async () => {
                          setPendingKey(`cal-swap-${b.id}`);
                          try {
                            const res = await dataSource.swapBackup({
                              date: b.date,
                              backupPlanId: b.id,
                              expectedRevision: b.revision,
                              clientMutationId: makeMutationId('cal-swap'),
                            });
                            onRecordVersion(res.syncVersion);
                            await invalidateAllWardrobeQueries(qc);
                            onToast('已设为当日主选', 'success');
                          } catch (err) {
                            await handleActionError(err);
                          } finally {
                            setPendingKey(null);
                          }
                        }}
                      >
                        <ArrowLeftRight size={14} />
                        <span>设为主选</span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`移除备选 ${b.title}`}
                        disabled={pendingKey !== null}
                        onClick={() => setConfirmRemovePlan(b)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        )}
      </OverlaySheet>

      <ConfirmDialog
        open={Boolean(confirmRemovePlan)}
        title="移除这条穿搭计划？"
        description={`将从 ${confirmRemovePlan?.date ?? ''} 移除「${confirmRemovePlan?.title ?? ''}」，不会删除衣橱单品或已收藏搭配。`}
        confirmLabel="确认移除"
        danger
        pending={pendingKey === 'cal-rm'}
        onCancel={() => setConfirmRemovePlan(null)}
        onConfirm={async () => {
          if (!confirmRemovePlan) return;
          setPendingKey('cal-rm');
          try {
            const res = await dataSource.removePlan({
              planId: confirmRemovePlan.id,
              expectedRevision: confirmRemovePlan.revision,
              clientMutationId: makeMutationId('cal-rm'),
            });
            onRecordVersion(res.syncVersion);
            await invalidateAllWardrobeQueries(qc);
            setConfirmRemovePlan(null);
            onToast('已移除该计划', 'info');
          } catch (err) {
            setConfirmRemovePlan(null);
            await handleActionError(err);
          } finally {
            setPendingKey(null);
          }
        }}
      />
    </div>
  );
}
