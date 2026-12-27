import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ActionError,
  buildWishlistPatch,
  extractDomain,
  formatPrice,
  getCategoryLabel,
  getPrimaryImage,
  getSeasonLabel,
  getStyleLabel,
  getSubcategoryLabel,
  getWishlistStatusLabel,
  validateAttributeDraft,
  VERDICT_LABELS,
  wishlistToDraft,
  type AttributeDraft,
  type Garment,
  type WishlistItem,
  type WishlistStatus,
  type WishlistVerdict,
} from '../contract';
import { dataSource, invalidateAllWardrobeQueries } from '../data';
import { copyText, formatShortDate, makeMutationId } from '../utils/helpers';
import { readClosetPages } from '../utils/closetCounts';
import { diffDraftFields } from '../utils/revisionConflict';
import { COMMON_PROMPTS, buildWishlistOutfitImagePrompt } from '../utils/prompts';
import {
  buildWishlistOutfitPreview,
  resolveWishlistPreviewTarget,
  type WishlistOutfitPreview,
} from '../utils/collageMembers';
import { AttributeEditor } from './AttributeEditor';
import { JOINT_COLLAGE, OutfitCollage } from './OutfitCollage';
import { useCollageAccess } from './CollageScope';
import {
  ArrowLeft,
  Edit3,
  ExternalLink,
  Heart,
  PackageCheck,
  Trash2,
} from './Icons';
import {
  ColorBadges,
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  OverlaySheet,
  SkeletonGrid,
  SlidingSegments,
  SmartImage,
  ImageSourceNote,
} from './UiPrimitives';

function verdictBadgeClass(verdict?: WishlistVerdict): string {
  if (verdict === 'worth_buying') return 'badge-success';
  if (verdict === 'consider') return 'badge-ai';
  if (verdict === 'not_recommended') return 'badge-danger';
  return 'badge-neutral';
}

function verdictCornerClass(verdict?: WishlistVerdict): string {
  if (verdict === 'worth_buying') return 'success';
  if (verdict === 'consider') return 'ai';
  if (verdict === 'not_recommended') return 'danger';
  return '';
}

export function WishlistView({
  onOpenGarment,
  onToast,
  onRecordVersion,
  onDisconnected,
}: {
  onOpenGarment: (id: string) => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onRecordVersion: (version: number) => void;
  onDisconnected: () => void;
}) {
  const qc = useQueryClient();
  const [statusTab, setStatusTab] = useState<WishlistStatus>('interested');
  const [verdictFilter, setVerdictFilter] = useState<'all' | WishlistVerdict>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [initialDraft, setInitialDraft] = useState<AttributeDraft | null>(null);
  const [draft, setDraft] = useState<AttributeDraft | null>(null);
  const [baseRevision, setBaseRevision] = useState<number | null>(null);
  const [conflictItem, setConflictItem] = useState<WishlistItem | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [confirmBuy, setConfirmBuy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const saveMutRef = useRef<{ sig: string; id: string } | null>(null);
  const productMediaRef = useRef<HTMLDivElement | null>(null);

  const listQuery = useQuery({
    queryKey: ['wishlist', statusTab, verdictFilter],
    queryFn: async () => {
      try {
        return await dataSource.listWishlist({
          filter: {
            status: statusTab,
            ...(verdictFilter !== 'all' ? { verdict: verdictFilter } : {}),
          },
        });
      } catch (err) {
        if (err instanceof ActionError && err.code === 'not_connected') onDisconnected();
        throw err;
      }
    },
  });

  const detailQuery = useQuery({
    queryKey: ['wishlist-item', selectedId],
    enabled: Boolean(selectedId),
    queryFn: async () => {
      try {
        return await dataSource.getWishlistItem({ id: selectedId! });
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

  const collageAccess = useCollageAccess();
  const suggestedPreviews = useMemo<WishlistOutfitPreview[]>(() => {
    const current = detailQuery.data;
    if (!JOINT_COLLAGE || !current?.assessment || collageAccess.state !== 'allowed') return [];
    return current.assessment.suggestedOutfits.map((so) =>
      buildWishlistOutfitPreview(current, so, garmentMap),
    );
  }, [detailQuery.data, garmentMap, collageAccess.state]);

  useEffect(() => {
    setEditing(false);
    setBaseRevision(null);
    setConflictItem(null);
    setFormError(null);
    setConfirmBuy(false);
    setConfirmDelete(false);
    saveMutRef.current = null;
  }, [selectedId]);

  const item = detailQuery.data;

  const focusProductMedia = () => {
    const target = productMediaRef.current;
    if (!target) return;
    if (typeof target.focus === 'function') target.focus();
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest', behavior:
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  };

  const enterEdit = () => {
    if (!item) return;
    const snap = wishlistToDraft(item);
    setBaseRevision(item.revision);
    setConflictItem(null);
    setInitialDraft(snap);
    setDraft(snap);
    setFormError(null);
    saveMutRef.current = null;
    setEditing(true);
  };

  const handleError = async (err: unknown, keepDraft: boolean) => {
    if (err instanceof ActionError && err.code === 'not_connected') {
      onDisconnected();
      return;
    }
    if (err instanceof ActionError && err.code === 'mutation_conflict') {
      saveMutRef.current = null;
      const msg = err.message || '操作编号已用于不同内容，请重试保存';
      if (keepDraft) setFormError(msg);
      else onToast(msg, 'warn');
      return;
    }
    if (err instanceof ActionError && err.code === 'revision_conflict') {
      let latest = err.current as WishlistItem | undefined;
      if (latest) {
        qc.setQueryData(['wishlist-item', selectedId], latest);
      } else {
        const refetched = await detailQuery.refetch();
        latest = refetched.data;
      }
      await invalidateAllWardrobeQueries(qc);
      if (keepDraft) {
        saveMutRef.current = null;
        if (latest) setConflictItem(latest);
        setFormError('编辑期间该种草项已被更新，已保留你的草稿，请选择处理方式');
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
    if (!item || !initialDraft || !draft || baseRevision === null) return;
    const valErr = validateAttributeDraft(draft);
    if (valErr) {
      setFormError(valErr);
      return;
    }
    const patch = buildWishlistPatch(initialDraft, draft);
    if (Object.keys(patch).length === 0) {
      setEditing(false);
      setBaseRevision(null);
      setConflictItem(null);
      onToast('没有需要保存的修改', 'info');
      return;
    }
    const sig = JSON.stringify({ id: item.id, rev: baseRevision, patch });
    if (!saveMutRef.current || saveMutRef.current.sig !== sig) {
      saveMutRef.current = { sig, id: makeMutationId('w-upd') };
    }
    setPendingAction('save');
    setFormError(null);
    try {
      const res = await dataSource.updateWishlistItem({
        id: item.id,
        expectedRevision: baseRevision,
        clientMutationId: saveMutRef.current.id,
        patch,
      });
      saveMutRef.current = null;
      qc.setQueryData(['wishlist-item', item.id], res.item);
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['wishlist'] });
      setEditing(false);
      setBaseRevision(null);
      setConflictItem(null);
      onToast('已保存修改', 'success');
    } catch (err) {
      await handleError(err, true);
    } finally {
      setPendingAction(null);
    }
  };

  const handleSetStatus = async (targetStatus: WishlistStatus) => {
    if (!item) return;
    setPendingAction(targetStatus);
    try {
      const res = await dataSource.setWishlistStatus({
        id: item.id,
        status: targetStatus,
        expectedRevision: item.revision,
        clientMutationId: makeMutationId(`w-${targetStatus}`),
      });
      qc.setQueryData(['wishlist-item', item.id], res.item);
      onRecordVersion(res.syncVersion);
      await invalidateAllWardrobeQueries(qc);
      setConfirmBuy(false);
      if (targetStatus === 'purchased') {
        onToast('已转入衣橱', 'success');
        setSelectedId(null);
      } else {
        onToast(`已移入「${getWishlistStatusLabel(targetStatus)}」`, 'info');
        setSelectedId(null);
      }
    } catch (err) {
      setConfirmBuy(false);
      await handleError(err, false);
    } finally {
      setPendingAction(null);
    }
  };

  const handleDelete = async () => {
    if (!item) return;
    setPendingAction('delete');
    try {
      const res = await dataSource.deleteWishlistItem({
        id: item.id,
        expectedRevision: item.revision,
        clientMutationId: makeMutationId('w-del'),
      });
      onRecordVersion(res.syncVersion);
      await qc.invalidateQueries({ queryKey: ['wishlist'] });
      setConfirmDelete(false);
      setSelectedId(null);
      onToast('已删除种草记录', 'success');
    } catch (err) {
      setConfirmDelete(false);
      await handleError(err, false);
    } finally {
      setPendingAction(null);
    }
  };

  const wishPrompt = COMMON_PROMPTS.find((p) => p.id === 'wishlist')?.prompt;

  return (
    <div className="stack">
      <SlidingSegments
        ariaLabel="种草状态筛选"
        value={statusTab}
        onChange={setStatusTab}
        options={[
          { value: 'interested', label: '想买' },
          { value: 'purchased', label: '已买' },
          { value: 'rejected', label: '不考虑' },
        ]}
      />

      <div className="chip-scroll">
        {(
          [
            { value: 'all', label: '全部结论' },
            { value: 'worth_buying', label: '建议买' },
            { value: 'consider', label: '再想想' },
            { value: 'not_recommended', label: '不建议' },
          ] as const
        ).map((opt) => (
          <button
            key={opt.value}
            type="button"
            className={`chip ${verdictFilter === opt.value ? 'selected' : ''}`}
            onClick={() => setVerdictFilter(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {listQuery.isLoading ? (
        <SkeletonGrid count={4} />
      ) : listQuery.isError ? (
        <ErrorBlock
          message={listQuery.error instanceof Error ? listQuery.error.message : '加载种草列表失败'}
          onRetry={() => void listQuery.refetch()}
        />
      ) : listQuery.data && listQuery.data.items.length === 0 ? (
        <EmptyState
          icon={<Heart size={22} />}
          title={statusTab === 'interested' ? '种草列表是空的' : '这个状态下暂无记录'}
          description="把商品链接或截图发给 AI，它会自动识别、对比衣橱并给出买前结论。"
          promptToCopy={statusTab === 'interested' ? wishPrompt : undefined}
          promptLabel="复制指令：种草评估"
          onCopied={(msg, ok) => onToast(msg, ok ? 'success' : 'warn')}
        />
      ) : (
        <div className="item-grid">
          {listQuery.data?.items.map((w) => {
            const verdict = w.assessment?.verdict ?? 'unknown';
            const domain = extractDomain(w.productUrl);
            return (
              <button
                key={w.id}
                type="button"
                className="item-card"
                onClick={() => setSelectedId(w.id)}
              >
                <SmartImage
                  image={getPrimaryImage(w.images)}
                  alt={w.name}
                  onRefreshSignature={() => listQuery.refetch()}
                >
                  <span className={`media-corner-badge ${verdictCornerClass(verdict)}`}>
                    {VERDICT_LABELS[verdict]}
                  </span>
                </SmartImage>
                <div className="item-card-body">
                  <div className="item-card-title">{w.name}</div>
                  <div className="item-card-meta tabular">
                    {w.price !== undefined ? <span>{formatPrice(w.price)}</span> : null}
                    {w.price !== undefined && domain ? <span>·</span> : null}
                    {domain ? <span>{domain}</span> : null}
                  </div>
                  {w.assessment?.summary ? (
                    <div className="item-card-reason">{w.assessment.summary}</div>
                  ) : null}
                  {w.assessment?.generatedAt ? (
                    <div className="section-meta tabular">
                      {formatShortDate(w.assessment.generatedAt)} 评估
                    </div>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Wishlist Detail Sheet */}
      <OverlaySheet
        open={Boolean(selectedId)}
        fullscreen
        title={editing ? '编辑种草' : item?.name ?? '种草详情'}
        onClose={() => {
          if (editing) setEditing(false);
          else setSelectedId(null);
        }}
        leftSlot={
          <button
            type="button"
            className="icon-btn"
            aria-label={editing ? '取消编辑' : '返回'}
            onClick={() => {
              if (editing) setEditing(false);
              else setSelectedId(null);
            }}
          >
            <ArrowLeft size={18} />
          </button>
        }
        rightSlot={
          item && !editing ? (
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
          <div className="skeleton" style={{ aspectRatio: '3 / 4', maxWidth: 300, margin: '0 auto', borderRadius: 22 }} />
        ) : detailQuery.isError ? (
          <ErrorBlock
            message={detailQuery.error instanceof Error ? detailQuery.error.message : '加载种草详情失败'}
            onRetry={() => void detailQuery.refetch()}
          />
        ) : item && editing && draft ? (
          <div className="stack">
            {conflictItem && initialDraft ? (
              <section className="card-compact stack-sm" role="alert" style={{ borderColor: 'var(--color-ai)' }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>
                  检测到并发更新（基线 v{baseRevision} → 最新 v{conflictItem.revision}）
                </div>
                <div className="muted-note">
                  {(() => {
                    const changed = diffDraftFields(initialDraft, wishlistToDraft(conflictItem));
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
                      saveMutRef.current = null;
                    }}
                  >
                    保留草稿，基于 v{conflictItem.revision} 重试
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => {
                      const refreshed = wishlistToDraft(conflictItem);
                      setBaseRevision(conflictItem.revision);
                      setInitialDraft(refreshed);
                      setDraft(refreshed);
                      setConflictItem(null);
                      setFormError(null);
                      saveMutRef.current = null;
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
              includeGarmentOnly={false}
              errorText={formError}
              disabled={pendingAction !== null}
            />
          </div>
        ) : item ? (
          <div className="detail-split">
            <div
              className={
                JOINT_COLLAGE
                  ? 'detail-split-media carousel-stage wishlist-product-stage'
                  : 'detail-split-media carousel-stage'
              }
              ref={JOINT_COLLAGE ? productMediaRef : undefined}
              tabIndex={JOINT_COLLAGE ? -1 : undefined}
              role={JOINT_COLLAGE ? 'group' : undefined}
              aria-label={JOINT_COLLAGE ? `${item.name} 商品展示区域` : undefined}
            >
              <SmartImage image={getPrimaryImage(item.images)} alt={item.name} variant="original">
                <span className={`media-corner-badge ${verdictCornerClass(item.assessment?.verdict)}`}>
                  {VERDICT_LABELS[item.assessment?.verdict ?? 'unknown']}
                </span>
              </SmartImage>
              <ImageSourceNote image={getPrimaryImage(item.images)} />
            </div>

            <div className="stack">
            {item.assessment ? (
              <section className="card-compact stack">
                <div className="row-between">
                  <div className="row">
                    <span className={`badge ${verdictBadgeClass(item.assessment.verdict)}`}>
                      {VERDICT_LABELS[item.assessment.verdict]}
                    </span>
                    {typeof item.assessment.score === 'number' ? (
                      <span className="section-meta tabular">评分 {item.assessment.score}</span>
                    ) : null}
                  </div>
                  <span className="section-meta tabular">
                    {formatShortDate(item.assessment.generatedAt)}
                  </span>
                </div>
                <p style={{ margin: 0, fontSize: 14, color: 'var(--color-ink)', lineHeight: 1.55 }}>
                  {item.assessment.summary}
                </p>

                {item.assessment.matchReasons.length > 0 ? (
                  <div className="stack-sm">
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-success)' }}>
                      匹配理由
                    </span>
                    <ul className="bullet-list">
                      {item.assessment.matchReasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {item.assessment.conflictReasons.length > 0 ? (
                  <div className="stack-sm">
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-ai)' }}>
                      顾虑与冲突
                    </span>
                    <ul className="bullet-list">
                      {item.assessment.conflictReasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {item.assessment.similarOwnedItemIds.length > 0 ? (
                  <div className="stack-sm">
                    <span style={{ fontSize: 13, fontWeight: 600 }}>相似的已有单品</span>
                    <div className="combo-thumbs four">
                      {item.assessment.similarOwnedItemIds.map((gid) => {
                        const g = garmentMap.get(gid);
                        return (
                          <button
                            key={gid}
                            type="button"
                            className="combo-thumb-btn"
                            onClick={() => onOpenGarment(gid)}
                          >
                            <SmartImage image={getPrimaryImage(g?.images)} alt={g?.name ?? '已有单品'} />
                            <span className="combo-thumb-label">{g?.name ?? '查看单品'}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {item.assessment.suggestedOutfits.length > 0 ? (
                  <div className="stack-sm">
                    <span style={{ fontSize: 13, fontWeight: 600 }}>推荐搭配方案</span>
                    {item.assessment.suggestedOutfits.map((so, index) => {
                      const previewPrompt=item.status!=='purchased'&&item.status!=='archived'?buildWishlistOutfitImagePrompt(item,so,garmentMap):null;
                      const preview = suggestedPreviews[index];
                      return <div key={`${so.title}-${index}`} className="card-compact" style={{ background: 'var(--color-mist)' }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{so.title}</div>
                        <div className="muted-note" style={{ marginBottom: 8 }}>{so.reason}</div>
                        {JOINT_COLLAGE && preview && preview.items.length > 0 ? (
                          <div
                            className="wishlist-collage-preview"
                            data-preview-mode={preview.mode}
                            role="group"
                            aria-label={`推荐搭配预览：${so.title}，${preview.label}`}
                            aria-describedby={`wishlist-collage-hint-${index}`}
                          >
                            <div className="wishlist-collage-preview__head">
                              <span className="wishlist-collage-preview__label">{preview.label}</span>
                              <span className="wishlist-collage-preview__scope">{preview.scopeNote}</span>
                            </div>
                            <OutfitCollage
                              items={preview.items}
                              layoutMembers={preview.layoutMembers}
                              variant="main"
                              interactive
                              ariaLabel={`${so.title} ${preview.label}：${
                                preview.mode === 'simulated'
                                  ? '点击自有单品查看衣物，点击未购候选回到当前商品展示区域'
                                  : '点击查看已核对的自有单品'
                              }`}
                              onItemClick={(layerIndex) => {
                                const target = resolveWishlistPreviewTarget(preview, layerIndex);
                                if (!target) return;
                                if (target.kind === 'candidate') focusProductMedia();
                                else onOpenGarment(target.garmentId);
                              }}
                              onRefreshSignature={() => {
                                void garmentsQuery.refetch({ cancelRefetch: false });
                                if (preview.candidateIndex !== null) void detailQuery.refetch({ cancelRefetch: false });
                              }}
                            />
                            {preview.candidateMissingImage ? (
                              <p className="wishlist-collage-preview__missing" role="status">
                                未购候选暂无可用图片。
                              </p>
                            ) : null}
                            <p
                              className="wishlist-collage-preview__hint"
                              id={`wishlist-collage-hint-${index}`}
                            >
                              {preview.mode === 'simulated'
                                ? '点自有单品看详情，点候选回到商品。'
                                : '点单品查看详情。'}
                            </p>
                          </div>
                        ) : null}
                        <div className="combo-thumbs four">
                          {so.itemIds.map((gid) => {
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
                        {previewPrompt?<button type="button" className="tap-link" style={{display:'inline-flex',marginTop:8}} onClick={async()=>{const ok=await copyText(previewPrompt);onToast(ok?'已复制穿搭生图指令，回 AI 对话粘贴即可':'复制失败，请在 AI 对话中说明这套搭配',ok?'success':'warn');}}>复制穿搭生图指令</button>:null}
                      </div>
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}

            <section className="card-compact stack-sm">
              <div className="row-between">
                <span style={{ fontSize: 15, fontWeight: 700 }}>商品信息</span>
                {item.productUrl ? (
                  <a
                    href={item.productUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="tap-link"
                  >
                    <span>查看原链接</span>
                    <ExternalLink size={13} />
                  </a>
                ) : null}
              </div>
              <div className="detail-kv-grid">
                <div className="detail-kv">
                  <span className="detail-kv-k">分类</span>
                  <span className="detail-kv-v">
                    {getCategoryLabel(item.category)}
                    {item.subcategory ? ` · ${getSubcategoryLabel(item.subcategory)}` : ''}
                  </span>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">颜色</span>
                  <span className="detail-kv-v">
                    <ColorBadges colors={item.colors} showMode />
                  </span>
                </div>
                {item.productColorName || item.productColorCode ? <div className="detail-kv"><span className="detail-kv-k">商品官方颜色</span><span className="detail-kv-v">{[item.productColorName,item.productColorCode].filter(Boolean).join(" · ")}</span></div> : null}
                <div className="detail-kv">
                  <span className="detail-kv-k">季节</span>
                  <span className="detail-kv-v">
                    {item.seasons.map(getSeasonLabel).join(' / ') || '未设'}
                  </span>
                </div>
                <div className="detail-kv">
                  <span className="detail-kv-k">风格</span>
                  <span className="detail-kv-v">
                    {item.styles.map(getStyleLabel).join(' / ') || '未设'}
                  </span>
                </div>
                {item.price !== undefined ? (
                  <div className="detail-kv">
                    <span className="detail-kv-k">价格</span>
                    <span className="detail-kv-v tabular">{formatPrice(item.price)}</span>
                  </div>
                ) : null}
                {item.temperatureRange && (item.temperatureRange.minC !== undefined || item.temperatureRange.maxC !== undefined) ? (
                  <div className="detail-kv">
                    <span className="detail-kv-k">适穿温度</span>
                    <span className="detail-kv-v tabular">
                      {item.temperatureRange.minC ?? '不限'}°C ～ {item.temperatureRange.maxC ?? '不限'}°C
                    </span>
                  </div>
                ) : null}
                {item.material ? (
                  <div className="detail-kv">
                    <span className="detail-kv-k">材质</span>
                    <span className="detail-kv-v">{item.material}</span>
                  </div>
                ) : null}
              </div>
              {item.notes ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--color-ink-secondary)', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                  {item.notes}
                </p>
              ) : null}
            </section>

            {item.status !== 'purchased' && item.status !== 'archived' ? (
              <div className="stack-sm">
                <button
                  type="button"
                  className="btn btn-success btn-block"
                  disabled={pendingAction !== null}
                  onClick={() => setConfirmBuy(true)}
                >
                  <PackageCheck size={16} />
                  <span>已买，转入衣橱</span>
                </button>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ flex: 1 }}
                    disabled={pendingAction !== null || item.status === 'rejected'}
                    onClick={() => void handleSetStatus('rejected')}
                  >
                    <span>不考虑</span>
                  </button>
                  {item.status==='rejected'&&<button type="button" className="btn btn-secondary" style={{flex:1}} disabled={pendingAction!==null} onClick={()=>void handleSetStatus('interested')}>恢复想买</button>}
                </div>
              </div>
            ) : item.convertedGarmentId ? (
              <button
                type="button"
                className="btn btn-primary btn-block"
                onClick={() => onOpenGarment(item.convertedGarmentId!)}
              >
                查看衣橱中的这件单品
              </button>
            ) : null}

            <div style={{ textAlign: 'center' }}>
              <button
                type="button"
                className="btn-danger-text"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={15} />
                <span>删除这条种草</span>
              </button>
            </div>
            </div>
          </div>
        ) : null}
      </OverlaySheet>

      <ConfirmDialog
        open={confirmBuy}
        title="确认已买并转入衣橱？"
        description={`将「${item?.name ?? ''}」标记为已买后，服务器会自动把整理好的属性转入你的衣橱列表。`}
        confirmLabel="确认转入"
        pending={pendingAction === 'purchased'}
        onCancel={() => setConfirmBuy(false)}
        onConfirm={() => void handleSetStatus('purchased')}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="删除这条种草？"
        description="删除后无法恢复，历史评估分析也会一并移除。"
        confirmLabel="确认删除"
        danger
        pending={pendingAction === 'delete'}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
