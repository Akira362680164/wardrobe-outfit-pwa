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
import type { ImageRef } from '../contract';
import { copyText } from '../utils/helpers';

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
    <div className="toast-layer" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}`}
          onClick={() => onDismiss(t.id)}
        >
          {t.kind === 'success' ? (
            <CheckCircle2 size={16} aria-hidden="true" />
          ) : t.kind === 'error' || t.kind === 'warn' ? (
            <AlertCircle size={16} aria-hidden="true" />
          ) : null}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

const overlayStack: string[] = [];
let overlayCounter = 0;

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
    closedByPopRef.current = false;
    overlayStack.push(id);
    setZIndex(40 + overlayStack.length * 10);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    let pushedHistory = false;
    try {
      window.history.pushState({ awOverlay: id }, '');
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }

    const handlePop = () => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      closedByPopRef.current = true;
      onCloseRef.current();
    };

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && overlayStack[overlayStack.length - 1] === id) {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    window.addEventListener('popstate', handlePop);
    window.addEventListener('keydown', handleKey);

    return () => {
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('keydown', handleKey);
      const idx = overlayStack.indexOf(id);
      if (idx !== -1) overlayStack.splice(idx, 1);
      if (overlayStack.length === 0) {
        document.body.style.overflow = prevOverflow;
      }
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
          {rightSlot ?? <div style={{ width: 40, flexShrink: 0 }} />}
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
  const onCancelRef = useRef(onCancel);
  const closedByPopRef = useRef(false);
  onCancelRef.current = onCancel;
  if (!idRef.current) {
    overlayCounter += 1;
    idRef.current = `dialog-${overlayCounter}`;
  }

  const [zIndex, setZIndex] = useState(80);

  useEffect(() => {
    if (!open) return;
    const id = idRef.current;
    closedByPopRef.current = false;
    overlayStack.push(id);
    setZIndex(45 + overlayStack.length * 10);

    let pushedHistory = false;
    try {
      window.history.pushState({ awOverlay: id }, '');
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }

    const handlePop = () => {
      if (overlayStack[overlayStack.length - 1] !== id) return;
      closedByPopRef.current = true;
      if (!pending) onCancelRef.current();
    };

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && overlayStack[overlayStack.length - 1] === id && !pending) {
        event.preventDefault();
        onCancelRef.current();
      }
    };

    window.addEventListener('popstate', handlePop);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('popstate', handlePop);
      window.removeEventListener('keydown', handleKey);
      const idx = overlayStack.indexOf(id);
      if (idx !== -1) overlayStack.splice(idx, 1);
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
    };
  }, [open, pending]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop center"
      style={{ zIndex }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !pending) onCancel();
      }}
    >
      <div className="overlay-dialog" role="alertdialog" aria-modal="true" aria-label={title}>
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
  const retriedRef = useRef<string | null>(null);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const handleError = () => {
    const key = image?.assetId ?? src;
    if (onRefreshSignature && retriedRef.current !== key) {
      retriedRef.current = key;
      setFailed(true);
      void onRefreshSignature();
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
        <img src={src} alt={alt} loading="lazy" onError={handleError} />
      )}
      {children}
    </div>
  );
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
  subtitle,
  onOpenSettings,
}: {
  title: string;
  subtitle?: string;
  onOpenSettings: () => void;
}) {
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="app-title-group">
          <h1 className="app-title">{title}</h1>
          {subtitle ? <span className="app-subtitle tabular">{subtitle}</span> : null}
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
