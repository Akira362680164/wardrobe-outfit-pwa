import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  COLOR_CATALOG, COLOR_HUE_GROUPS,
  COLOR_SWATCHES,
  GARMENT_CATEGORY_CATALOG,
  GARMENT_STATUS_LABELS,
  SEASON_CATALOG,
} from '../generated/catalog';
import {
  ActionError,
  buildGarmentPatch,
  formatPrice,
  garmentToDraft,
  getCategoryLabel,
  getGarmentStatusLabel,
  getPrimaryImage,
  getPrimaryImageIndex,
  getSeasonLabel,
  getStyleLabel,
  getSubcategoryLabel,
  validateAttributeDraft,
  type AttributeDraft,
  type Garment,
  type GarmentFilter,
  type GarmentStatus,
} from '../contract';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import { copyText, formatShortDate, makeMutationId, todayIsoDate } from '../utils/helpers';
import { diffDraftFields } from '../utils/revisionConflict';
import { buildPairWithItemPrompt, COMMON_PROMPTS } from '../utils/prompts';
import { pendingIssues, reviewQuestion, LEGACY_REASON } from '../utils/garmentReview';
import {closetCounts,readClosetPages,seasonForDate} from '../utils/closetCounts';
import { AttributeEditor } from './AttributeEditor';
import { GarmentMeasurementsCard } from './GarmentMeasurementsCard';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Search,
  Shirt,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from './Icons';
import {
  ColorBadges,
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  OverlaySheet,
  SkeletonGrid,
  SmartImage,
  ImageSourceNote,
  TempRangeBar,
} from './UiPrimitives';

function statusBadgeClass(status: GarmentStatus): string {
  if (status === 'laundry') return 'ai';
  if (status === 'repair') return 'danger';
  return '';
}

export function GarmentDetailSheet({
  garmentId,
  onReview,
  onClose,
  onToast,
  onClearToasts,
  onRecordVersion,
  onDisconnected,
}: {
  garmentId: string | null;
  onReview: (id:string) => void;
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onClearToasts?: () => void;
  onRecordVersion: (version: number) => void;
  onDisconnected: () => void;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [conflictItem, setConflictItem] = useState<Garment | null>(null);
  const [initialDraft, setInitialDraft] = useState<AttributeDraft | null>(null);
  const [draft, setDraft] = useState<AttributeDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [imgIndex, setImgIndex] = useState(0);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmDeleteImgId, setConfirmDeleteImgId] = useState<string | null>(null);
  const saveMutationRef = useRef<{ sig: string; id: string } | null>(null);
  const initImgForRef = useRef<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['garment', garmentId],
    enabled: Boolean(garmentId),
    queryFn: async () => {
      try {
        return await dataSource.getGarment({ id: garmentId! });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  useEffect(() => {
    setEditing(false);
    setBaseRevision(null);
    setConflictItem(null);
    setFormError(null);
    setImgIndex(0);
    setConfirmDeleteOpen(false);
    setConfirmDeleteImgId(null);
    saveMutationRef.current = null;
    initImgForRef.current = null;
  }, [garmentId]);

  const garment = detailQuery.data;

  useEffect(() => {
    if (!garment) return;
    if (garment.id === garmentId && initImgForRef.current !== garment.id) {
      initImgForRef.current = garment.id;
      setImgIndex(getPrimaryImageIndex(garment.images));
      return;
    }
    if (imgIndex >= garment.images.length) {
      setImgIndex(Math.max(0, garment.images.length - 1));
    }
  }, [garment, garmentId, imgIndex]);

  const enterEdit = () => {
    if (!garment) return;
    const snap = garmentToDraft(garment);
    setBaseRevision(garment.revision);
    setConflictItem(null);
    setInitialDraft(snap);
    setDraft(snap);
    setFormError(null);
    saveMutationRef.current = null;
    setEditing(true);
  };

  const handleMutationError = async (err: unknown, keepDraft: boolean) => {
    if (err instanceof ActionError && err.code === 'not_connected') {
      onDisconnected();
      return;
    }
    if (err instanceof ActionError && err.code === 'not_found') {
      onToast('这件单品已不存在', 'warn');
      await invalidateAllWardrobeQueries(qc);
      onClose();
      return;
    }
    if (err instanceof ActionError && err.code === 'mutation_conflict') {
      saveMutationRef.current = null;
      const msg = err.message || '操作编号已用于不同内容，请重试保存';
      if (keepDraft) setFormError(msg);
      else onToast(msg, 'warn');
      return;
    }
    if (err instanceof ActionError && err.code === 'revision_conflict') {
      let latest = err.current as Garment | undefined;
      if (latest) {
        qc.setQueryData(['garment', garmentId], latest);
      } else {
        const refetched = await detailQuery.refetch();
        latest = refetched.data;
      }
      await qc.invalidateQueries({ queryKey: ['garments'] });
      if (keepDraft) {
        saveMutationRef.current = null;
        if (latest) setConflictItem(latest);
        setFormError('编辑期间该单品已被更新，已保留你的草稿，请选择处理方式');
        return;
      }
      onToast('内容已在别处更新，已刷新', 'warn');
      return;
    }
    const msg = err instanceof Error ? err.message : '操作失败，请重试';
    if (keepDraft) {
      setFormError(msg);
      return;
    }
    onToast(msg, 'error');
  };

  const handleSave = async () => {
    if (!garment || !initialDraft || !draft || baseRevision === null) return;
    const validationErr = validateAttributeDraft(draft);
    if (validationErr) {
      setFormError(validationErr);
      return;
    }
    const patch = buildGarmentPatch(initialDraft, draft);
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      setBaseRevision(null);
      setConflictItem(null);
      onToast('没有需要保存的修改', 'info');
      return;
    }
    const sig = JSON.stringify({ id: garment.id, rev: baseRevision, patch });
    if (!saveMutationRef.current || saveMutationRef.current.sig !== sig) {
      saveMutationRef.current = { sig, id: makeMutationId('g-upd') };
    }
    setFormError(null);
    setPendingAction('save');
    try {
      const res = await dataSource.updateGarment({
        id: garment.id,
        expectedRevision: baseRevision,
        clientMutationId: saveMutationRef.current.id,
        patch,
      });
      saveMutationRef.current = null;
      qc.setQueryData(['garment', garment.id], res.item);
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      setEditing(false);
      setBaseRevision(null);
      setConflictItem(null);
      onToast('已保存修改', 'success');
    } catch (err) {
      await handleMutationError(err, true);
    } finally {
      setPendingAction(null);
    }
  };

  const handleDelete = async () => {
    if (!garment) return;
    setPendingAction('delete');
    try {
      const res = await dataSource.deleteGarment({
        id: garment.id,
        expectedRevision: garment.revision,
        clientMutationId: makeMutationId('g-del'),
      });
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      setConfirmDeleteOpen(false);
      onClose();
      onToast(`已删除「${garment.name}」`, 'success');
    } catch (err) {
      setConfirmDeleteOpen(false);
      await handleMutationError(err, false);
    } finally {
      setPendingAction(null);
    }
  };

  const handleSetPrimary = async () => {
    if (!garment) return;
    const currentImg = garment.images[imgIndex];
    if (!currentImg || currentImg.isPrimary) return;
    setPendingAction('primary');
    try {
      const res = await dataSource.setPrimaryImage({
        garmentId: garment.id,
        assetId: currentImg.assetId,
        expectedRevision: garment.revision,
        clientMutationId: makeMutationId('g-img-pri'),
      });
      qc.setQueryData(['garment', garment.id], res.item);
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['garments'] });
      setImgIndex(0);
      onToast('已设为主图', 'success');
    } catch (err) {
      await handleMutationError(err, false);
    } finally {
      setPendingAction(null);
    }
  };

  const handleDeleteImage = async () => {
    if (!garment || !confirmDeleteImgId) return;
    setPendingAction('del-img');
    try {
      const res = await dataSource.deleteGarmentImage({
        garmentId: garment.id,
        assetId: confirmDeleteImgId,
        expectedRevision: garment.revision,
        clientMutationId: makeMutationId('g-img-del'),
      });
      qc.setQueryData(['garment', garment.id], res.item);
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['garments'] });
      setConfirmDeleteImgId(null);
      onToast('已删除图片', 'success');
    } catch (err) {
      setConfirmDeleteImgId(null);
      await handleMutationError(err, false);
    } finally {
      setPendingAction(null);
    }
  };

  const activeImg = garment?.images[imgIndex];

  return (
    <>
      <OverlaySheet
        open={Boolean(garmentId)}
        fullscreen
        title={editing ? '编辑单品' : garment?.name ?? '单品详情'}
        onClose={() => {
          if (editing) setEditing(false);
          else onClose();
        }}
        leftSlot={
          <button
            type="button"
            className="icon-btn"
            aria-label={editing ? '取消编辑' : '返回'}
            onClick={() => {
              if (editing) setEditing(false);
              else onClose();
            }}
          >
            <ArrowLeft size={18} />
          </button>
        }
        rightSlot={
          garment && !editing ? (
            <button type="button" className="icon-btn" aria-label="编辑" onClick={enterEdit}>
              <Edit3 size={18} />
            </button>
          ) : (
            <div style={{ width: 40, flexShrink: 0 }} />
          )
        }
        footer={
          editing && draft ? (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1 }}
                disabled={pendingAction !== null}
                onClick={() => setEditing(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1.5 }}
                disabled={pendingAction !== null}
                onClick={() => void handleSave()}
              >
                {pendingAction === 'save' ? '保存中…' : '保存修改'}
              </button>
            </>
          ) : undefined
        }
      >
        {detailQuery.isLoading ? (
          <div className="stack">
            <div className="skeleton" style={{ aspectRatio: '3 / 4', maxWidth: 320, width: '100%', margin: '0 auto', borderRadius: 22 }} />
            <div className="skeleton" style={{ height: 64, borderRadius: 14 }} />
          </div>
        ) : detailQuery.isError ? (
          <ErrorBlock
            message={detailQuery.error instanceof Error ? detailQuery.error.message : '加载单品失败'}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : garment && editing && draft ? (
          <div className="stack">
            {conflictItem && initialDraft ? (
              <section className="card-compact stack-sm" role="alert" style={{ borderColor: 'var(--color-ai)' }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  检测到并发更新（基线 v{baseRevision} → 最新 v{conflictItem.revision}）
                </div>
                <div className="muted-note">
                  {(() => {
                    const changed = diffDraftFields(initialDraft, garmentToDraft(conflictItem));
                    return changed.length > 0
                      ? `服务端已改动字段：${changed.join('、')}`
                      : '服务端修订号已前进，当前字段内容与你打开编辑时一致';
                  })()}
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      setBaseRevision(conflictItem.revision);
                      setConflictItem(null);
                      setFormError(null);
                      saveMutationRef.current = null;
                    }}
                  >
                    保留草稿，基于 v{conflictItem.revision} 重试
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      const refreshed = garmentToDraft(conflictItem);
                      setBaseRevision(conflictItem.revision);
                      setInitialDraft(refreshed);
                      setDraft(refreshed);
                      setConflictItem(null);
                      setFormError(null);
                      saveMutationRef.current = null;
                    }}
                  >
                    放弃草稿，采用新版
                  </button>
                </div>
              </section>
            ) : null}
            <AttributeEditor
              draft={draft}
              onChange={setDraft}
              includeGarmentOnly
              errorText={formError}
              disabled={pendingAction !== null}
            />
          </div>
        ) : garment ? (
          <div className="detail-split">
            <div className="detail-split-media carousel-wrap">
              <div className="carousel-stage">
                <SmartImage
                  image={activeImg}
                  alt={garment.name}
                  variant="original"
                  onRefreshSignature={() => detailQuery.refetch()}
                >
                  {activeImg?.isPrimary ? (
                    <span className="media-corner-badge">主图</span>
                  ) : null}
                  {garment.status !== 'active' ? (
                    <span className={`media-corner-badge right ${statusBadgeClass(garment.status)}`}>
                      {getGarmentStatusLabel(garment.status)}
                    </span>
                  ) : null}
                </SmartImage>
              </div>
              {garment.images.length > 1 ? (
                <>
                  <button
                    type="button"
                    className="carousel-nav prev"
                    aria-label="上一张"
                    onClick={() =>
                      setImgIndex((i) => (i - 1 + garment.images.length) % garment.images.length)
                    }
                  >
                    <ChevronLeft size={18} />
                  </button>
                  <button
                    type="button"
                    className="carousel-nav next"
                    aria-label="下一张"
                    onClick={() => setImgIndex((i) => (i + 1) % garment.images.length)}
                  >
                    <ChevronRight size={18} />
                  </button>
                  <div className="carousel-thumbs">
                    {garment.images.map((img, idx) => (
                      <button
                        key={img.assetId}
                        type="button"
                        className={`carousel-thumb ${idx === imgIndex ? 'active' : ''}`}
                        aria-label={`查看第 ${idx + 1} 张`}
                        onClick={() => setImgIndex(idx)}
                      >
                        <SmartImage image={img} alt={`${garment.name}-${idx + 1}`} />
                      </button>
                    ))}
                  </div>
                </>
              ) : null}

              <ImageSourceNote image={activeImg} />

              {activeImg ? (
                <div className="row" style={{ justifyContent: 'center' }}>
                  {!activeImg.isPrimary ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={pendingAction !== null}
                      onClick={() => void handleSetPrimary()}
                    >
                      <Star size={14} />
                      <span>{pendingAction === 'primary' ? '设置中…' : '设为主图'}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-soft btn-sm"
                    disabled={pendingAction !== null}
                    onClick={() => {
                      onClearToasts?.();
                      setConfirmDeleteImgId(activeImg.assetId);
                    }}
                  >
                    <Trash2 size={14} />
                    <span>删除这张图</span>
                  </button>
                </div>
              ) : null}
            </div>

            <div className="stack">
            {garment.needsReview ? (
              <div className="info-banner warn">
                <span>{pendingIssues(garment).map(i=>reviewQuestion(i,garment)).join("；")||LEGACY_REASON}</span><button className="tap-link" onClick={()=>onReview(garment.id)}>进入待核对</button>
              </div>
            ) : null}

            <section className="card-compact stack">
              <div className="row-between">
                <span style={{ fontSize: 15, fontWeight: 700 }}>属性</span>
                <span className="badge badge-neutral">{getGarmentStatusLabel(garment.status)}</span>
              </div>
              <div className="detail-kv-grid">
                <div className="detail-kv">
                  <span className="detail-kv-k">分类</span>
                  <span className="detail-kv-v">
                    {getCategoryLabel(garment.category)}
                    {garment.subcategory ? ` · ${getSubcategoryLabel(garment.subcategory)}` : ''}
                  </span>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">颜色</span>
                  <span className="detail-kv-v">
                    <ColorBadges colors={garment.colors} showMode />
                  </span>
                </div>
                {garment.productColorName || garment.productColorCode ? <div className="detail-kv"><span className="detail-kv-k">商品官方颜色</span><span className="detail-kv-v">{[garment.productColorName, garment.productColorCode].filter(Boolean).join(" · ")}</span></div> : null}
                <div className="detail-kv">
                  <span className="detail-kv-k">季节</span>
                  <span className="detail-kv-v">
                    {garment.seasons.map(getSeasonLabel).join(' / ') || '未设'}
                  </span>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">风格</span>
                  <span className="detail-kv-v">
                    {garment.styles.map(getStyleLabel).join(' / ') || '未设'}
                  </span>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">适穿温度（参考）</span>
                  <div className="detail-kv-v">
                    <TempRangeBar range={garment.temperatureRange} />
                  </div>
                </div>
                {garment.material ? (
                  <div className="detail-kv">
                    <span className="detail-kv-k">材质</span>
                    <span className="detail-kv-v">{garment.material}</span>
                  </div>
                ) : null}
                {garment.price !== undefined ? (
                  <div className="detail-kv">
                    <span className="detail-kv-k">价格</span>
                    <span className="detail-kv-v tabular">{formatPrice(garment.price)}</span>
                  </div>
                ) : null}
              </div>
              {garment.notes ? (
                <div className="detail-kv">
                  <span className="detail-kv-k">备注</span>
                  <span style={{ fontSize: 13, color: 'var(--color-ink-secondary)' }}>
                    {garment.notes}
                  </span>
                </div>
              ) : null}
            </section>

            <GarmentMeasurementsCard value={garment.measurements} />

            <section className="card-compact stack-sm">
              <div className="row-between">
                <span style={{ fontSize: 15, fontWeight: 700 }}>穿着记录</span>
                <span className="section-meta tabular">共 {garment.wornDates.length} 次</span>
              </div>
              {garment.wornDates.length > 0 ? (
                <>
                  <div className="muted-note tabular">
                    最近一次：{formatShortDate(garment.wornDates[0])}
                  </div>
                  <div className="chip-row">
                    {garment.wornDates.slice(0, 6).map((d) => (
                      <span key={d} className="badge badge-neutral tabular">
                        {formatShortDate(d)}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <p className="muted-note">还没有穿着记录。</p>
              )}
            </section>

            {garment.aiStyleAdvice ? (
              <section className="card-compact stack-sm">
                <span style={{ fontSize: 15, fontWeight: 700 }}>AI 风格建议</span>
                <p style={{ margin: 0, fontSize: 13, color: 'var(--color-ink-secondary)', lineHeight: 1.6 }}>
                  {garment.aiStyleAdvice.summary}
                </p>
                {garment.aiStyleAdvice.pairingTips.length > 0 ? (
                  <ul className="bullet-list">
                    {garment.aiStyleAdvice.pairingTips.map((tip) => (
                      <li key={tip}>{tip}</li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}

            <button
              type="button"
              className="btn btn-ai btn-block"
              onClick={async () => {
                const ok = await copyText(buildPairWithItemPrompt(garment.name, garment.id));
                onToast(ok ? '已复制搭配指令，去对话发送即可' : '复制失败', ok ? 'success' : 'warn');
              }}
            >
              <Copy size={16} />
              <span>复制指令：用它搭一套</span>
            </button>

            <div style={{ textAlign: 'center', paddingTop: 4 }}>
              <button
                type="button"
                className="btn-danger-text"
                onClick={() => {
                  onClearToasts?.();
                  setConfirmDeleteOpen(true);
                }}
              >
                <Trash2 size={15} />
                <span>删除这件单品</span>
              </button>
            </div>
            </div>
          </div>
        ) : null}
      </OverlaySheet>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="删除这件单品？"
        description={`删除「${garment?.name ?? ''}」后将从衣橱移除，无法撤销。`}
        confirmLabel="确认删除"
        danger
        pending={pendingAction === 'delete'}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void handleDelete()}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteImgId)}
        title="删除这张图片？"
        description="删除后无法恢复；如果还有其他图片，将自动切换主图。"
        confirmLabel="删除图片"
        danger
        pending={pendingAction === 'del-img'}
        onCancel={() => setConfirmDeleteImgId(null)}
        onConfirm={() => void handleDeleteImage()}
      />
    </>
  );
}

export function WardrobeView({
  onOpenGarment,
  onReview,
  onToast,
  onDisconnected,
}: {
  onOpenGarment: (id: string) => void;
  onReview: (id:string,nextIds:string[])=>void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onDisconnected: () => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<Omit<GarmentFilter, 'locationId'>>({});
  const [filterOpen, setFilterOpen] = useState(false);

  const effectiveFilter = useMemo<GarmentFilter>(
    () => ({
      ...filter,
      ...(queryText.trim() ? { query: queryText.trim() } : {}),
    }),
    [filter, queryText],
  );

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filter.category) n += 1;
    if (filter.colorFamily || filter.color) n += 1;
    if(filter.subcategory) n += 1;
    if (filter.season) n += 1;
    if (filter.status) n += 1;
    return n;
  }, [filter]);

  const season=seasonForDate(todayIsoDate());
  const filtered=activeFilterCount>0||!!queryText.trim();
  const reviewRef=useRef<HTMLElement|null>(null);
  const scrollPending=useRef(false);
  const fetchCloset=async(filter:GarmentFilter={})=>{
    try{return await readClosetPages(dataSource,filter);}
    catch(err){if(err instanceof ActionError&&err.code==='not_connected')onDisconnected();throw err;}
  };
  const allQuery=useQuery({queryKey:['garments','header-full'],queryFn:()=>fetchCloset()});
  const filteredQuery=useQuery({queryKey:['garments','filtered-full',effectiveFilter],enabled:filtered,queryFn:()=>fetchCloset(effectiveFilter)});
  const activeQuery=filtered?filteredQuery:allQuery;
  const listQuery={...activeQuery,data:activeQuery.data?{items:activeQuery.data.items.filter(g=>filter.status==='archived'||g.status!=='archived'),total:activeQuery.data.items.filter(g=>filter.status==='archived'||g.status!=='archived').length}:undefined};
  const counts=allQuery.data?closetCounts(allQuery.data.items,season):undefined;
  const recentReview=allQuery.data?.items.filter(g=>g.needsReview&&g.status!=='archived')??[];
  useEffect(()=>{if(scrollPending.current&&!filtered&&reviewRef.current){scrollPending.current=false;reviewRef.current.scrollIntoView({behavior:'smooth',block:'start'});}},[filtered,recentReview.length]);
  const clearFilters = () => {
    setFilter({});
    setQueryText('');
  };

  const intakePrompt = COMMON_PROMPTS.find((p) => p.id === 'intake')?.prompt;

  return (
    <div className="stack">
      <div className="search-bar">
        <div className="search-input-wrap">
          <Search size={17} className="search-icon" aria-hidden="true" />
          <input
            type="search"
            className="text-input search-input"
            aria-label="搜索衣橱"
            placeholder="搜索名称、材质或备注"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
          />
          {queryText ? (
            <button
              type="button"
              className="search-clear"
              aria-label="清除搜索"
              onClick={() => setQueryText('')}
            >
              <X size={15} />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className={`filter-btn ${activeFilterCount > 0 ? 'active' : ''}`}
          onClick={() => setFilterOpen(true)}
        >
          <SlidersHorizontal size={16} />
          <span>筛选</span>
          {activeFilterCount > 0 ? (
            <span className="filter-count tabular">{activeFilterCount}</span>
          ) : null}
        </button>
      </div>

      {counts ? (
        <div className="stats-bar closet-counts tabular" aria-label="衣橱统计">
          <button className="tap-link" onClick={clearFilters}>全部 {counts.all} 件</button><span aria-hidden="true">·</span>
          <button className="tap-link" onClick={()=>{setFilter({season,status:'active'});setQueryText('');}}>本季适穿 {counts.seasonal} 件</button><span aria-hidden="true">·</span>
          <button className="tap-link" onClick={()=>{scrollPending.current=true;clearFilters();if(reviewRef.current){scrollPending.current=false;reviewRef.current.scrollIntoView({behavior:'smooth',block:'start'});}else if(!counts.pending){scrollPending.current=false;onToast('暂无待核对单品','info');}}}>待核对 {counts.pending} 件</button>
        </div>
      ) : allQuery.isError ? (filtered?<div className="muted-note">衣橱统计读取失败 <button type="button" className="tap-link" onClick={()=>void allQuery.refetch()}>重试</button></div>:null) : <div className="muted-note">正在读取衣橱统计…</div>}
      {filtered && listQuery.data && <div className="stats-bar tabular"><span>找到 {listQuery.data.total} 件</span><button className="tap-link" onClick={clearFilters}>清空筛选</button></div>}

      {recentReview.length > 0 && activeFilterCount === 0 && !queryText.trim() ? (
        <section aria-label="待核对" ref={reviewRef}>
          <div className="section-head" style={{ marginBottom: 8 }}>
            <h2 className="section-title">待核对</h2>
            <span className="badge badge-ai tabular">{recentReview.length} 件待核对</span>
          </div>
          <div className="review-strip">
            {recentReview.map((g, index) => (
              <button
                key={g.id}
                type="button"
                className="review-card"
                onClick={() => onReview(g.id,[...recentReview.slice(index+1),...recentReview.slice(0,index)].map(x=>x.id))}
              >
                <SmartImage
                  image={getPrimaryImage(g.images)}
                  alt={g.name}
                  onRefreshSignature={() => allQuery.refetch()}
                >
                  <span className="media-corner-badge ai">待核对</span>
                </SmartImage>
                <span className="review-card-name">{g.name}</span>
                <span className="review-card-reason">{pendingIssues(g).length?reviewQuestion(pendingIssues(g)[0],g)+(pendingIssues(g).length>1?" · 另有 "+(pendingIssues(g).length-1)+" 项":""):LEGACY_REASON}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {listQuery.isLoading ? (
        <SkeletonGrid count={6} />
      ) : listQuery.isError ? (
        <ErrorBlock
          message={listQuery.error instanceof Error ? listQuery.error.message : '加载衣橱失败'}
          onRetry={() => void listQuery.refetch()}
        />
      ) : listQuery.data && listQuery.data.items.length === 0 ? (
        activeFilterCount > 0 || queryText.trim() ? (
          <EmptyState
            icon={<Search size={22} />}
            title="没有找到匹配的单品"
            description="换个关键词，或者清空筛选条件看看全部衣物。"
            actionLabel="清除筛选"
            onAction={clearFilters}
          />
        ) : (
          <EmptyState
            icon={<Shirt size={22} />}
            title="衣橱还是空的"
            description="在对话里发几张衣服照片或订单截图，AI 识别后会自动入库到这里。"
            promptToCopy={intakePrompt}
            promptLabel="复制指令：录入新衣服"
            onCopied={(msg, ok) => onToast(msg, ok ? 'success' : 'warn')}
          />
        )
      ) : (
        <div className="item-grid">
          {listQuery.data?.items.map((g) => (
            <button
              key={g.id}
              type="button"
              className="item-card"
              onClick={() => onOpenGarment(g.id)}
            >
              <SmartImage
                image={getPrimaryImage(g.images)}
                alt={g.name}
                onRefreshSignature={() => listQuery.refetch()}
              >
                {g.status !== 'active' ? (
                  <span className={`media-corner-badge ${statusBadgeClass(g.status)}`}>
                    {getGarmentStatusLabel(g.status)}
                  </span>
                ) : g.needsReview ? (
                  <span className="media-corner-badge ai">待核对</span>
                ) : null}
              </SmartImage>
              <div className="item-card-body">
                <div className="item-card-title">{g.name}</div>
                <div className="item-card-meta tabular">
                  <span>{getCategoryLabel(g.category)}</span>
                  <span>·</span>
                  <ColorBadges colors={g.colors} />
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      <OverlaySheet
        open={filterOpen}
        title="筛选单品"
        onClose={() => setFilterOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              style={{ flex: 1 }}
              onClick={() => setFilter({})}
            >
              清空
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1.5 }}
              onClick={() => setFilterOpen(false)}
            >
              查看结果
            </button>
          </>
        }
      >
        <div className="stack">
          <div className="form-field">
            <span className="form-label">分类</span>
            <div className="chip-row">
              {GARMENT_CATEGORY_CATALOG.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`chip ${filter.category === cat.id ? 'selected' : ''}`}
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      category: prev.category === cat.id ? undefined : cat.id, subcategory: undefined,
                    }))
                  }
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {filter.category ? <div className="form-field"><span className="form-label">细分类</span><div className="chip-row">{GARMENT_CATEGORY_CATALOG.find(c => c.id===filter.category)?.subcategories.map(sub => <button key={sub.id} type="button" className={`chip ${filter.subcategory===sub.id?"selected":""}`} onClick={()=>setFilter(prev=>({...prev,subcategory:prev.subcategory===sub.id?undefined:sub.id}))}>{sub.label}</button>)}</div></div> : null}
          <div className="form-field">
            <span className="form-label">状态</span>
            <div className="chip-row">
              {(['active', 'laundry', 'repair', 'archived'] as GarmentStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`chip ${filter.status === st ? 'selected' : ''}`}
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      status: prev.status === st ? undefined : st,
                    }))
                  }
                >
                  {GARMENT_STATUS_LABELS[st]}
                </button>
              ))}
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">季节</span>
            <div className="chip-row">
              {SEASON_CATALOG.map((s) => (
                <button
                  key={s.value}
                  type="button"
                  className={`chip ${filter.season === s.value ? 'selected' : ''}`}
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      season: prev.season === s.value ? undefined : s.value,
                    }))
                  }
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">颜色</span>
            <div className="chip-row">{COLOR_HUE_GROUPS.map(g=><button key={g.id} type="button" className={`chip ${filter.colorFamily===g.id?"selected":""}`} onClick={()=>setFilter(prev=>({...prev,colorFamily:prev.colorFamily===g.id?undefined:g.id,color:undefined}))}>{g.label}</button>)}</div>
            <div className="swatch-grid">
              {COLOR_CATALOG.filter(c=>COLOR_HUE_GROUPS.some(g=>g.id===filter.colorFamily&&(g.colors as readonly string[]).includes(c.value))).map((c) => (
                <button
                  key={c.value}
                  type="button"
                  className={`swatch-option ${filter.color === c.value ? 'selected' : ''}`}
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      color: prev.color === c.value ? undefined : c.value,
                    }))
                  }
                >
                  <span
                    className="swatch-dot"
                    style={{
                      background: COLOR_SWATCHES[c.value]?.bg ?? '#ccc',
                      borderColor: COLOR_SWATCHES[c.value]?.border ?? 'var(--color-label-edge)',
                    }}
                  />
                  <span>{c.value}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </OverlaySheet>
    </div>
  );
}
