import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  COLOR_CATALOG,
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
  getSeasonLabel,
  getStyleLabel,
  getSubcategoryLabel,
  validateAttributeDraft,
  type AttributeDraft,
  type ClosetLocation,
  type Garment,
  type GarmentFilter,
  type GarmentStatus,
} from '../contract';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import { copyText, formatShortDate, makeMutationId } from '../utils/helpers';
import { buildPairWithItemPrompt, COMMON_PROMPTS } from '../utils/prompts';
import { AttributeEditor } from './AttributeEditor';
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
  TempRangeBar,
} from './UiPrimitives';

function statusBadgeClass(status: GarmentStatus): string {
  if (status === 'laundry') return 'ai';
  if (status === 'repair') return 'danger';
  return '';
}

export function GarmentDetailSheet({
  garmentId,
  locations,
  onClose,
  onToast,
  onClearToasts,
  onRecordVersion,
  onDisconnected,
}: {
  garmentId: string | null;
  locations: ClosetLocation[];
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onClearToasts?: () => void;
  onRecordVersion: (version: number) => void;
  onDisconnected: () => void;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [initialDraft, setInitialDraft] = useState<AttributeDraft | null>(null);
  const [draft, setDraft] = useState<AttributeDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [imgIndex, setImgIndex] = useState(0);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmDeleteImgId, setConfirmDeleteImgId] = useState<string | null>(null);
  const saveMutationRef = useRef<{ sig: string; id: string } | null>(null);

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
    setFormError(null);
    setImgIndex(0);
    setConfirmDeleteOpen(false);
    setConfirmDeleteImgId(null);
    saveMutationRef.current = null;
  }, [garmentId]);

  const garment = detailQuery.data;

  useEffect(() => {
    if (garment && imgIndex >= garment.images.length) {
      setImgIndex(Math.max(0, garment.images.length - 1));
    }
  }, [garment, imgIndex]);

  const enterEdit = () => {
    if (!garment) return;
    const snap = garmentToDraft(garment);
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
    if (err instanceof ActionError && err.code === 'revision_conflict') {
      onToast('内容已在别处更新，已刷新', 'warn');
      if (err.current) {
        qc.setQueryData(['garment', garmentId], err.current as Garment);
        if (keepDraft) {
          const refreshed = garmentToDraft(err.current as Garment);
          setInitialDraft(refreshed);
          setDraft(refreshed);
        }
      } else {
        await detailQuery.refetch();
      }
      await qc.invalidateQueries({ queryKey: ['garments'] });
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
    if (!garment || !initialDraft || !draft) return;
    const validationErr = validateAttributeDraft(draft);
    if (validationErr) {
      setFormError(validationErr);
      return;
    }
    const patch = buildGarmentPatch(initialDraft, draft);
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      onToast('没有需要保存的修改', 'info');
      return;
    }
    const sig = JSON.stringify({ id: garment.id, rev: garment.revision, patch });
    if (!saveMutationRef.current || saveMutationRef.current.sig !== sig) {
      saveMutationRef.current = { sig, id: makeMutationId('g-upd') };
    }
    setFormError(null);
    setPendingAction('save');
    try {
      const res = await dataSource.updateGarment({
        id: garment.id,
        expectedRevision: garment.revision,
        clientMutationId: saveMutationRef.current.id,
        patch,
      });
      saveMutationRef.current = null;
      qc.setQueryData(['garment', garment.id], res.item);
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      setEditing(false);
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

  const locName = garment ? locations.find((l) => l.id === garment.locationId)?.name ?? '未设置' : '';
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
          <AttributeEditor
            draft={draft}
            onChange={setDraft}
            includeGarmentOnly
            locations={locations}
            errorText={formError}
            disabled={pendingAction !== null}
          />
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
                <span>AI 刚入库，核对分类和颜色无误后可点右上角编辑确认保存。</span>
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
                  <span className="detail-kv-k">适穿温度</span>
                  <div className="detail-kv-v">
                    <TempRangeBar range={garment.temperatureRange} />
                  </div>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">位置</span>
                  <span className="detail-kv-v">{locName}</span>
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
  onToast,
  onDisconnected,
}: {
  onOpenGarment: (id: string) => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onDisconnected: () => void;
}) {
  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<GarmentFilter>({});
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
    if (filter.color) n += 1;
    if (filter.season) n += 1;
    if (filter.status) n += 1;
    if (filter.locationId) n += 1;
    return n;
  }, [filter]);

  const listQuery = useQuery({
    queryKey: ['garments', effectiveFilter],
    queryFn: async () => {
      try {
        return await dataSource.listGarments({ filter: effectiveFilter, limit: 200 });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const locationsQuery = useQuery({
    queryKey: ['locations'],
    queryFn: () => dataSource.listLocations(),
  });

  const recentReview = useMemo(
    () => (listQuery.data?.items ?? []).filter((g) => g.needsReview),
    [listQuery.data],
  );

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

      {listQuery.data ? (
        <div className="stats-bar tabular">
          <span>
            共 {listQuery.data.stats.total} 件 · 清洗中 {listQuery.data.stats.laundry}
            {activeFilterCount > 0 || queryText.trim()
              ? ` · 当前匹配 ${listQuery.data.total} 件`
              : ''}
          </span>
          {activeFilterCount > 0 ? (
            <button
              type="button"
              className="tap-link"
              onClick={clearFilters}
            >
              清空筛选
            </button>
          ) : null}
        </div>
      ) : null}

      {recentReview.length > 0 && activeFilterCount === 0 && !queryText.trim() ? (
        <section aria-label="最近入库待确认">
          <div className="section-head" style={{ marginBottom: 8 }}>
            <h2 className="section-title">最近入库</h2>
            <span className="badge badge-ai tabular">{recentReview.length} 件待核对</span>
          </div>
          <div className="review-strip">
            {recentReview.map((g) => (
              <button
                key={g.id}
                type="button"
                className="review-card"
                onClick={() => onOpenGarment(g.id)}
              >
                <SmartImage
                  image={g.images[0]}
                  alt={g.name}
                  onRefreshSignature={() => listQuery.refetch()}
                >
                  <span className="media-corner-badge ai">待确认</span>
                </SmartImage>
                <span className="review-card-name">{g.name}</span>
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
                image={g.images[0]}
                alt={g.name}
                onRefreshSignature={() => listQuery.refetch()}
              >
                {g.status !== 'active' ? (
                  <span className={`media-corner-badge ${statusBadgeClass(g.status)}`}>
                    {getGarmentStatusLabel(g.status)}
                  </span>
                ) : g.needsReview ? (
                  <span className="media-corner-badge ai">待确认</span>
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
                      category: prev.category === cat.id ? undefined : cat.id,
                    }))
                  }
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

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
            <span className="form-label">位置</span>
            <div className="chip-row">
              {(locationsQuery.data?.items ?? []).map((loc) => (
                <button
                  key={loc.id}
                  type="button"
                  className={`chip ${filter.locationId === loc.id ? 'selected' : ''}`}
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      locationId: prev.locationId === loc.id ? undefined : loc.id,
                    }))
                  }
                >
                  {loc.name}
                </button>
              ))}
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">颜色</span>
            <div className="swatch-grid">
              {COLOR_CATALOG.map((c) => (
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
                      borderColor: COLOR_SWATCHES[c.value]?.border ?? 'rgba(29,34,40,0.18)',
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
