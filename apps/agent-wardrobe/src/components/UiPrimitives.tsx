import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ImageOff,
  RefreshCw,
  Settings,
  Shirt,
  Sparkles,
  Sun,
  Heart,
  X,
} from './Icons';
import {
  formatColorSummary,
  formatTempRange,
  getPrimaryColorValues,
  type ColorInfo,
  type ImageRef,
  type TemperatureRange,
} from '../contract';
import { COLOR_SWATCHES } from '../generated/catalog';
import { copyText } from '../utils/helpers';
import { readForegroundBounds, subjectFitVariables, type SubjectFitVariables, type AlphaBounds } from '../utils/subjectImageFit';

export type TabKey = 'today' | 'wardrobe' | 'outfits' | 'wishlist';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

export function ToastLayer({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-layer" aria-label="提示消息">
      {toasts.map((t) => {
        const isError = t.kind === 'error';
        return (
          <div
            key={t.id}
            className={`toast ${t.kind}`}
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
          >
            <span className="toast-icon-slot" aria-hidden="true">
              {t.kind === 'success' ? (
                <CheckCircle2 size={16} />
              ) : (
                <AlertCircle size={16} />
              )}
            </span>
            <span className="toast-text">{t.text}</span>
            <button
              type="button"
              className="toast-close"
              aria-label="关闭提示"
              onClick={() => onDismiss(t.id)}
            >
              <X size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

const overlayStack: string[] = [];
let overlayCounter = 0;
let savedBodyOverflow = '';

function lockBodyScroll() {
  if (overlayStack.length === 1) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}

function unlockBodyScroll() {
  if (overlayStack.length === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const selectors = [
    'button:not([disabled])',
    '[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(selectors)).filter(
    (el) => el.offsetParent !== null,
  );
}

function trapFocus(event: KeyboardEvent, container: HTMLElement | null) {
  if (event.key !== 'Tab' || !container) return;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !container.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

export function OverlaySheet({
  open,
  title,
  onClose,
  fullscreen = false,
  leftSlot,
  rightSlot,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  fullscreen?: boolean;
  leftSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const idRef = useRef<string>('');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const closedByPopRef = useRef(false);
  onCloseRef.current = onClose;

  if (!idRef.current) {
    overlayCounter += 1;
    idRef.current = `sheet-${overlayCounter}`;
  }

  const [zIndex, setZIndex] = useState(50);

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    closedByPopRef.current = false;
    overlayStack.push(id);
    setZIndex(40 + overlayStack.length * 10);
    lockBodyScroll();

    const rafId = window.requestAnimationFrame(() => {
      const focusables = getFocusableElements(panelRef.current);
      if (focusables.length > 0 && !panelRef.current?.contains(document.activeElement)) {
        focusables[0].focus();
      }
    });

    let pushedHistory = false;
    try {
      window.history.pushState({ awOverlay: id }, '');
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }

    const handlePop = () => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      if (
        window.history.state &&
        (window.history.state as { awOverlay?: string }).awOverlay === id
      ) {
        return;
      }
      closedByPopRef.current = true;
      onCloseRef.current();
    };

    const handleKey = (event: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      } else {
        trapFocus(event, panelRef.current);
      }
    };

    window.addEventListener('popstate', handlePop);
    window.addEventListener('keydown', handleKey);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('keydown', handleKey);
      const idx = overlayStack.indexOf(id);
      if (idx !== -1) overlayStack.splice(idx, 1);
      unlockBodyScroll();
      if (
        pushedHistory &&
        !closedByPopRef.current &&
        window.history.state &&
        (window.history.state as { awOverlay?: string }).awOverlay === id
      ) {
        try {
          window.history.back();
        } catch {
          // ignore
        }
      }
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try {
          previousFocus.focus();
        } catch {
          // ignore
        }
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop"
      style={{ zIndex }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`overlay-sheet ${fullscreen ? 'fullscreen' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="sheet-header">
          {leftSlot ?? (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          )}
          <h2 className="sheet-title">{title}</h2>
          {rightSlot ?? <div style={{ width: 44, flexShrink: 0 }} />}
        </div>
        <div className="sheet-body">{children}</div>
        {footer ? <div className="sheet-footer">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  pending = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const idRef = useRef<string>('');
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const pendingRef = useRef(pending);
  const closedByPopRef = useRef(false);
  onCancelRef.current = onCancel;
  pendingRef.current = pending;

  if (!idRef.current) {
    overlayCounter += 1;
    idRef.current = `dialog-${overlayCounter}`;
  }

  const [zIndex, setZIndex] = useState(80);

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    closedByPopRef.current = false;
    overlayStack.push(id);
    setZIndex(45 + overlayStack.length * 10);
    lockBodyScroll();

    const rafId = window.requestAnimationFrame(() => {
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length > 0) focusables[0].focus();
    });

    let pushedHistory = false;
    try {
      window.history.pushState({ awOverlay: id }, '');
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }

    const handlePop = () => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      if (pendingRef.current) {
        try {
          window.history.pushState({ awOverlay: id }, '');
        } catch {
          // ignore
        }
        return;
      }
      closedByPopRef.current = true;
      onCancelRef.current();
    };

    const handleKey = (event: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      if (event.key === 'Escape' && !pendingRef.current) {
        event.preventDefault();
        onCancelRef.current();
      } else {
        trapFocus(event, dialogRef.current);
      }
    };

    window.addEventListener('popstate', handlePop);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('keydown', handleKey);
      const idx = overlayStack.indexOf(id);
      if (idx !== -1) overlayStack.splice(idx, 1);
      unlockBodyScroll();
      if (
        pushedHistory &&
        !closedByPopRef.current &&
        window.history.state &&
        (window.history.state as { awOverlay?: string }).awOverlay === id
      ) {
        try {
          window.history.back();
        } catch {
          // ignore
        }
      }
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try {
          previousFocus.focus();
        } catch {
          // ignore
        }
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop center"
      style={{ zIndex }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="overlay-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
      >
        <h3 className="overlay-dialog-title">{title}</h3>
        <p className="overlay-dialog-desc">{description}</p>
        <div className="overlay-dialog-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={pending}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`}
            disabled={pending}
            onClick={onConfirm}
          >
            {pending ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ColorBadges({
  colors,
  showMode = false,
}: {
  colors: ColorInfo;
  showMode?: boolean;
}) {
  const values = getPrimaryColorValues(colors);
  const modeSuffix =
    showMode && colors.mode === 'main_with_accent'
      ? '（主+辅）'
      : showMode && colors.mode === 'multicolor'
        ? '（多色）'
        : '';
  return (
    <span className="color-badge-inline">
      <span className="color-dots-stack" aria-hidden="true">
        {values.slice(0, 3).map((val) => {
          const sw = COLOR_SWATCHES[val];
          return (
            <span
              key={val}
              className="swatch-mini"
              style={{
                background: sw?.bg ?? '#9aa3ab',
                borderColor: sw?.border ?? 'var(--color-swatch-edge-strong)',
              }}
            />
          );
        })}
      </span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {formatColorSummary(colors)}
        {modeSuffix}
      </span>
    </span>
  );
}

export function TempRangeBar({ range }: { range?: TemperatureRange }) {
  const text = formatTempRange(range);
  if (!text || !range) return <span>未设</span>;
  const minBound = -15;
  const maxBound = 35;
  const span = maxBound - minBound;
  const lo = Math.max(minBound, Math.min(maxBound, range.minC ?? minBound));
  const hi = Math.max(lo, Math.min(maxBound, range.maxC ?? maxBound));
  const leftPct = ((lo - minBound) / span) * 100;
  const widthPct = Math.max(8, ((hi - lo) / span) * 100);
  return (
    <div className="temp-bar-wrap">
      <span className="tabular">{text}</span>
      <div
        className="temp-bar-track"
        role="img"
        aria-label={`适穿温度 ${text}`}
      >
        <div
          className="temp-bar-active"
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
        />
      </div>
    </div>
  );
}

export function SmartImage({
  image,
  alt,
  variant = 'thumb',
  onRefreshSignature,
  children,
}: {
  image?: ImageRef | null;
  alt: string;
  variant?: 'thumb' | 'original';
  onRefreshSignature?: () => unknown;
  children?: React.ReactNode;
}) {
  const src = image ? (variant === 'original' ? image.originalUrl : image.thumbUrl) : '';
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [subject, setSubject] = useState<{ src: string; bounds: AlphaBounds; width: number; height: number } | null>(null);
  const [subjectFit, setSubjectFit] = useState<{ src: string; vars: SubjectFitVariables } | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const retriedRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setFailed(false);
    setRetryNonce(0);
    retriedRef.current = null;
  }, [src]);

  useEffect(() => {
    const frame = frameRef.current;
    if (subject?.src !== src || !frame || failed ||
        typeof CSS === 'undefined' || !CSS.supports('overflow', 'clip')) {
      setSubjectFit(null);
      return;
    }
    const update = () => {
      const vars = subjectFitVariables(subject.bounds, subject.width, subject.height, frame.clientWidth, frame.clientHeight);
      setSubjectFit(prev => vars && prev?.src === src &&
        prev.vars['--subject-image-width'] === vars['--subject-image-width'] &&
        prev.vars['--subject-center-x'] === vars['--subject-center-x'] &&
        prev.vars['--subject-center-y'] === vars['--subject-center-y']
        ? prev : vars ? { src, vars } : null);
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [subject, src, failed]);

  const handleError = () => {
    const key = image?.assetId ?? src;
    if (onRefreshSignature && retriedRef.current !== key) {
      retriedRef.current = key;
      setFailed(true);
      Promise.resolve(onRefreshSignature())
        .then(() => {
          if (!mountedRef.current) return;
          setRetryNonce((n) => n + 1);
          setFailed(false);
        })
        .catch(() => {});
      return;
    }
    setFailed(true);
  };

  return (
    <div className="media-3x4">
      {!src || failed ? (
        <div className="media-placeholder" aria-label={`${alt} 图片暂不可用`}>
          <ImageOff size={20} aria-hidden="true" />
          <span>{image ? '图片待刷新' : '已移除'}</span>
        </div>
      ) : (
        <div ref={frameRef} className="smart-image-fit" data-alpha-bounds={subjectFit?.src === src ? 'true' : undefined}
          style={subjectFit?.src === src ? subjectFit.vars as React.CSSProperties : undefined}>
          <img
            key={`${src}#${retryNonce}`}
            src={src}
            alt={alt}
            loading="lazy"
            onError={handleError}
            onLoad={(event) => {
              const img = event.currentTarget;
              const bounds = readForegroundBounds(img);
              setSubject(bounds ? { src, bounds, width: img.naturalWidth, height: img.naturalHeight } : null);
            }}
          />
        </div>
      )}
      {children}
    </div>
  );
}

/** The authoritative image metadata is attached to this exact asset, not
 * the current primary slot. Older images can honestly have unknown sources. */
export function ImageSourceNote({ image }: { image?: ImageRef | null }) {
  const p=image?.provenance;
  const labels={official_product:'官网同款商品图',verified_retail:'可信电商同款图',owner_photo:'本人实拍',ai_reconstruction:'AI 忠实还原',ai_generated_outfit:'AI 生成套装效果图'};
  const approximate=!!(p&&(p.kind==="official_product"||p.kind==="verified_retail")&&typeof p.note==="string"&&p.note.startsWith("近似商品图："));
  const label=approximate?"近似商品图":p&&Object.prototype.hasOwnProperty.call(labels,p.kind)?labels[p.kind]:undefined;
  if(!p||!label)return null;
  let url:string|undefined;
  if(typeof p.sourceUrl==="string"){
    try{
      const u=new URL(p.sourceUrl);
      if(u.protocol==='https:'&&u.hostname.includes('.')&&!u.username&&!u.password&&
        ![...u.searchParams.keys()].some(k=>/token|signature|password|session|credential|api[_-]?key|authorization/i.test(k))&&
        !/token|signature|password|session|credential|authorization/i.test(u.hash))url=u.href;
    }catch{/* Never expose an untrusted image or secret URL. */}
  }
  return <div className="image-source-note" aria-label="图片来源">
    <span className="badge badge-neutral">{label}</span>
    {url?<a className="tap-link" href={url} target="_blank" rel="noopener noreferrer">查看出处</a>:null}
  </div>;
}

export function SkeletonGrid({ count = 6 }: { count?: number }) {
  return (
    <div className="item-grid" aria-busy="true" aria-label="加载中">
      {Array.from({ length: count }).map((_, idx) => (
        <div className="skeleton-card" key={idx}>
          <div className="skeleton" style={{ width: '100%', aspectRatio: '3 / 4', borderRadius: 18 }} />
          <div className="skeleton" style={{ height: 14, width: '72%' }} />
          <div className="skeleton" style={{ height: 12, width: '48%' }} />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  promptToCopy,
  promptLabel = '复制对话指令',
  actionLabel,
  onAction,
  onCopied,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  promptToCopy?: string;
  promptLabel?: string;
  actionLabel?: string;
  onAction?: () => void;
  onCopied?: (msg: string, ok: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!promptToCopy) return;
    const ok = await copyText(promptToCopy);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
    onCopied?.(ok ? '指令已复制，去对话粘贴即可' : '复制失败，请长按手动复制', ok);
  };

  return (
    <div className="state-card">
      <div className="state-icon">{icon}</div>
      <h3 className="state-title">{title}</h3>
      <p className="state-desc">{description}</p>
      {promptToCopy ? (
        <button type="button" className="btn btn-ai btn-sm" onClick={() => void handleCopy()}>
          {copied ? <ClipboardCheck size={15} /> : <Copy size={15} />}
          <span>{copied ? '已复制指令' : promptLabel}</span>
        </button>
      ) : null}
      {actionLabel && onAction ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onAction}>
          <span>{actionLabel}</span>
        </button>
      ) : null}
    </div>
  );
}

export function ErrorBlock({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="state-card" role="alert">
      <div className="state-icon" style={{ color: 'var(--color-danger)' }}>
        <AlertCircle size={22} />
      </div>
      <h3 className="state-title">加载遇到问题</h3>
      <p className="state-desc">{message}</p>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
        <RefreshCw size={15} />
        <span>重试</span>
      </button>
    </div>
  );
}

export function SlidingSegments<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      className="segmented"
      role="tablist"
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          aria-selected={value === opt.value}
          className={`seg-btn ${value === opt.value ? 'active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function AppHeader({
  title,
  onOpenSettings,
}: {
  title: string;
  onOpenSettings: () => void;
}) {
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="app-title-group">
          <h1 className="app-title">{title}</h1>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="设置"
          onClick={onOpenSettings}
        >
          <Settings size={19} />
        </button>
      </div>
    </header>
  );
}

export function BottomNav({
  active,
  onChange,
}: {
  active: TabKey;
  onChange: (tab: TabKey) => void;
}) {
  const items: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'today', label: '今日', icon: <Sun size={19} /> },
    { key: 'wardrobe', label: '衣橱', icon: <Shirt size={19} /> },
    { key: 'outfits', label: '搭配', icon: <Sparkles size={19} /> },
    { key: 'wishlist', label: '种草', icon: <Heart size={19} /> },
  ];

  return (
    <div className="bottom-nav-wrap">
      <nav className="bottom-nav" aria-label="主导航">
        {items.map((item) => {
          const isActive = active === item.key;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              className={`nav-item ${isActive ? 'active' : ''}`}
              onClick={() => onChange(item.key)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
