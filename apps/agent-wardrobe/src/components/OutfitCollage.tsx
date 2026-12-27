import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { Garment, ImageForegroundBox, ImageRef, OutfitLayoutMember } from '../contract';
import { buildLegacyCollageLayout as buildCollageLayout, pickPrimaryImage, type CollagePlacement } from '../utils/collageLayout';
import { readCollageImageAnalysis } from '../utils/subjectImageFit';
import { alphaMaskFromBox, type AlphaMask } from '../utils/collageAlpha';
import {
  parseTransformLinear,
  resolveCollageHit,
  type CollageHitLayer,
  type PixelPoint,
} from '../utils/collageHitTest';

import { JointOutfitCollage, type JointCollageProps } from './JointOutfitCollage';
import { JOINT_COLLAGE, useCollageAccess } from './CollageScope';
export { JOINT_COLLAGE };
export type { JointCollageProps, JointCollageItem } from './JointOutfitCollage';

export function OutfitCollage(props: JointCollageProps) {
  const access = useCollageAccess();
  if (access.state === 'pending') {
    const variant = props.variant ?? 'main';
    const placeholder = (
      <div className={'outfit-collage outfit-collage--' + variant}
        aria-busy="true" data-state="pending" aria-label="正在准备拼贴" />
    );
    // Reserve the control row before permission resolves. The placeholder
    // intentionally has no members, images, account data or click handlers.
    if (!JOINT_COLLAGE || !props.interactive) return placeholder;
    return (
      <div className={'outfit-collage-joint outfit-collage-joint--' + variant}
        data-state="pending" role="group" aria-busy="true" aria-label="正在准备拼贴">
        <div className="outfit-collage-joint__boards">{placeholder}</div>
      </div>
    );
  }
  const restricted = props.restricted || access.state !== 'allowed';
  // A layout rollback must never roll back the read-scope boundary.
  if (!JOINT_COLLAGE && !restricted) {
    return <LegacyOutfitCollage key={access.scope} {...props} items={[...props.items]} />;
  }
  return <JointOutfitCollage key={restricted ? 'restricted' : access.scope}
    {...props} items={restricted ? [] : props.items}
    restricted={restricted} scope={access.scope} />;
}

export interface OutfitCollageItem {
  id: string;
  garment?: Garment;
}

type CollageStyle = CSSProperties & { '--rot': string };

interface DomCollageLayer extends CollageHitLayer {
  img: HTMLImageElement | null;
}

let alphaCanvas: HTMLCanvasElement | null = null;

function readImageAlpha(img: HTMLImageElement, source: PixelPoint): number | null {
  try {
    if (!alphaCanvas) {
      alphaCanvas = document.createElement('canvas');
      alphaCanvas.width = 1;
      alphaCanvas.height = 1;
    }
    const ctx = alphaCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(img, source.x, source.y, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3] ?? 0;
  } catch {
    alphaCanvas = null;
    return null;
  }
}

function placementStyle(placement: CollagePlacement): CollageStyle {
  return {
    left: `${placement.x}%`,
    top: `${placement.y}%`,
    width: `${placement.w}%`,
    height: `${placement.h}%`,
    zIndex: placement.z,
    '--rot': `${placement.rot}deg`,
  };
}

function hasUsableImage(garment?: Garment): boolean {
  const image = pickPrimaryImage(garment?.images);
  return Boolean(image && (image.thumbUrl || image.originalUrl));
}

function shortLabel(name: string, maxChars: number): string {
  const clean = name.trim() || '单品';
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

function analysisCacheKey(itemKey: string, garment: Garment | undefined, image: ImageRef | null | undefined): string {
  const src = image ? image.thumbUrl || image.originalUrl : '';
  return `${itemKey}|${image?.assetId ?? ''}|${src}|${image?.expiresAt ?? ''}|${garment?.revision ?? ''}|${garment?.updatedAt ?? ''}`;
}

function CollageMedia({
  garment,
  itemKey,
  analysisKey,
  analysisSrc,
  fallbackBox,
  includeBodyBox,
  onRefreshSignature,
  onMissingChange,
  onAnalysis,
}: {
  garment?: Garment;
  itemKey: string;
  analysisKey: string;
  analysisSrc: string;
  fallbackBox?: ImageForegroundBox;
  includeBodyBox?: boolean;
  onRefreshSignature?: () => unknown;
  onMissingChange: (key: string, missing: boolean) => void;
  onAnalysis?: (key: string, src: string, analysis: { mask: AlphaMask; width?: number; height?: number; bodyBox?: ImageForegroundBox }) => void;
}) {
  const name = garment?.name ?? '单品';
  const image = pickPrimaryImage(garment?.images);
  const src = image ? image.thumbUrl || image.originalUrl : '';
  const [failed, setFailed] = useState(false);
  const retriedRef = useRef<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const analyzedRef = useRef<string>('');
  const analyzeBodyBox = Boolean(includeBodyBox && image?.foregroundBox);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const runAnalysis = useCallback((img: HTMLImageElement) => {
    if (!onAnalysis || analyzedRef.current === analysisKey) return;
    analyzedRef.current = analysisKey;
    const analysis = readCollageImageAnalysis(img, { includeBodyBox: analyzeBodyBox });
    if (analysis) {
      onAnalysis(analysisKey, analysisSrc, {
        mask: analysis.mask,
        width: analysis.width,
        height: analysis.height,
        ...(analysis.bodyBox ? { bodyBox: analysis.bodyBox } : {}),
      });
    } else {
      onAnalysis(analysisKey, analysisSrc, {
        mask: alphaMaskFromBox(fallbackBox),
        ...(img.naturalWidth ? { width: img.naturalWidth } : {}),
        ...(img.naturalHeight ? { height: img.naturalHeight } : {}),
      });
    }
  }, [analysisKey, analysisSrc, fallbackBox, analyzeBodyBox, onAnalysis]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight || failed) return;
    runAnalysis(img);
  }, [analysisKey, analysisSrc, failed, runAnalysis]);

  const missing = !src || failed;

  useEffect(() => {
    onMissingChange(itemKey, missing);
  }, [itemKey, missing, onMissingChange]);

  if (missing || !image) return null;

  return (
    <img
      key={analysisKey}
      ref={imgRef}
      className="outfit-collage__image"
      src={src}
      alt={name}
      loading="lazy"
      draggable={false}
      onError={() => {
        const key = image.assetId || src;
        if (onRefreshSignature && retriedRef.current !== key) {
          retriedRef.current = key;
          setFailed(true);
          void onRefreshSignature();
          return;
        }
        setFailed(true);
      }}
      onLoad={(event) => {
        runAnalysis(event.currentTarget);
      }}
    />
  );
}

function LegacyOutfitCollage({
  items,
  layoutMembers,
  variant = 'main',
  interactive = false,
  ariaLabel,
  onItemClick,
  onRefreshSignature,
}: {
  items: OutfitCollageItem[];
  layoutMembers?: readonly OutfitLayoutMember[];
  variant?: 'main' | 'compact';
  interactive?: boolean;
  ariaLabel?: string;
  onItemClick?: (index: number, itemId: string) => void;
  onRefreshSignature?: () => unknown;
}) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [failedMap, setFailedMap] = useState<Record<string, boolean>>({});
  const [analysisMap, setAnalysisMap] = useState<Record<string, {
    src: string;
    mask: AlphaMask;
    width?: number;
    height?: number;
    bodyBox?: ImageForegroundBox;
  } | undefined>>({});
  const handleMissingChange = useCallback((key: string, missing: boolean) => {
    setFailedMap((prev) => (Boolean(prev[key]) === missing ? prev : { ...prev, [key]: missing }));
  }, []);
  const handleAnalysis = useCallback((key: string, src: string, analysis: { mask: AlphaMask; width?: number; height?: number; bodyBox?: ImageForegroundBox }) => {
    setAnalysisMap((prev) => {
      const existing = prev[key];
      if (existing && existing.src === src && existing.mask === analysis.mask) return prev;
      return { ...prev, [key]: { ...analysis, src } };
    });
  }, []);

  const placements = useMemo(() => {
    const memberById = new Map<string, OutfitLayoutMember>();
    for (const member of layoutMembers ?? []) memberById.set(member.garmentId, member);
    return buildCollageLayout(
      items.map((item, index) => {
        const meta = memberById.get(item.id);
        const primary = pickPrimaryImage(item.garment?.images);
        const itemKey = `${item.id}-${index}`;
        const src = primary ? primary.thumbUrl || primary.originalUrl : '';
        const analysis = analysisMap[analysisCacheKey(itemKey, item.garment, primary)];
        const hasImage = Boolean(src) && !failedMap[itemKey];
        return {
          id: item.id,
          category: item.garment?.category,
          subcategory: item.garment?.subcategory,
          name: item.garment?.name,
          notes: item.garment?.notes,
          measurements: item.garment?.measurements,
          warmth: item.garment?.warmth,
          layerRole: meta?.layerRole,
          layerOrder: meta?.layerOrder,
          bodyZone: meta?.bodyZone,
          foregroundBox: primary?.foregroundBox,
          bodyBox: item.garment?.category === 'bags' && primary?.foregroundBox ? analysis?.bodyBox : undefined,
          imageWidth: primary?.width ?? analysis?.width,
          imageHeight: primary?.height ?? analysis?.height,
          hasImage,
          alphaMask: hasImage ? analysis?.mask : undefined,
        };
      }),
    );
  }, [items, layoutMembers, analysisMap, failedMap]);

  if (items.length === 0) return null;

  const entries = items.map((item, index) => {
    const itemKey = `${item.id}-${index}`;
    const name = item.garment?.name ?? '单品';
    return {
      item,
      index,
      itemKey,
      name,
      missing: !hasUsableImage(item.garment) || Boolean(failedMap[itemKey]),
    };
  });

  const missingEntries = entries.filter((entry) => entry.missing);
  const dense = missingEntries.length >= 4;
  const multi = missingEntries.length > 1;
  const maxChars = dense
    ? variant === 'compact'
      ? 5
      : 6
    : variant === 'compact'
      ? 6
      : 10;

  const handleBoardClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!interactive || event.detail <= 0 || !onItemClick) return;
    const board = boardRef.current;
    if (!board) return;

    const targetEl = event.target instanceof Element ? event.target : null;
    const labelEl = targetEl?.closest<HTMLElement>('[data-collage-label-index]');
    if (labelEl && board.contains(labelEl)) {
      const labelIndex = Number(labelEl.dataset.collageLabelIndex);
      const labelEntry = entries[labelIndex];
      if (labelEntry) {
        event.stopPropagation();
        onItemClick(labelEntry.index, labelEntry.item.id);
        return;
      }
    }

    const buttons = Array.from(
      board.querySelectorAll<HTMLButtonElement>(
        '.outfit-collage__item--interactive[data-collage-index]',
      ),
    );
    const layers: DomCollageLayer[] = [];
    for (const button of buttons) {
      const index = Number(button.dataset.collageIndex);
      const entry = entries[index];
      if (!entry) continue;
      const style = getComputedStyle(button);
      const zIndex = Number.parseInt(style.zIndex || '0', 10) || 0;
      const matrix = parseTransformLinear(style.transform);
      const img = button.querySelector<HTMLImageElement>('img.outfit-collage__image');
      if (
        img &&
        img.complete &&
        img.naturalWidth > 0 &&
        img.naturalHeight > 0 &&
        img.offsetWidth > 0 &&
        img.offsetHeight > 0
      ) {
        const rect = img.getBoundingClientRect();
        layers.push({
          index,
          zIndex,
          center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
          matrix,
          boxWidth: img.offsetWidth,
          boxHeight: img.offsetHeight,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          hasImage: true,
          img,
        });
      } else {
        const rect = button.getBoundingClientRect();
        layers.push({
          index,
          zIndex,
          center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
          matrix,
          boxWidth: button.offsetWidth,
          boxHeight: button.offsetHeight,
          naturalWidth: 0,
          naturalHeight: 0,
          hasImage: false,
          img: null,
        });
      }
    }

    const result = resolveCollageHit(
      { x: event.clientX, y: event.clientY },
      layers,
      (layer, source) => (layer.img ? readImageAlpha(layer.img, source) : null),
    );
    // 指针点击由可见像素/缺图文字/中央热区统一接管，阻止子按钮重复触发；
    // 键盘与读屏点击 detail===0 不进入此分支，继续走原生 button onClick。
    event.stopPropagation();
    if (result) {
      const hitEntry = entries[result.index];
      if (hitEntry) onItemClick(hitEntry.index, hitEntry.item.id);
    }
  };

  return (
    <div
      ref={boardRef}
      className={`outfit-collage outfit-collage--${variant}`}
      role={interactive ? 'group' : undefined}
      aria-label={interactive ? ariaLabel ?? '单品拼贴' : undefined}
      aria-hidden={interactive ? undefined : true}
      onClickCapture={interactive ? handleBoardClickCapture : undefined}
    >
      {entries.map(({ item, index, itemKey, name }) => {
        const placement = placements[index];
        if (!placement) return null;
        const style = placementStyle(placement);
        const primary = pickPrimaryImage(item.garment?.images);
        const analysisSrc = primary ? primary.thumbUrl || primary.originalUrl : '';
        const analysisKey = analysisCacheKey(itemKey, item.garment, primary);

        if (interactive) {
          return (
            <button
              key={itemKey}
              type="button"
              className="outfit-collage__item outfit-collage__item--interactive"
              style={style}
              data-collage-index={index}
              data-emphasis={placement.emphasis}
              data-role={placement.role}
              aria-label={`查看或更换 ${name}`}
              onClick={() => onItemClick?.(index, item.id)}
            >
              <CollageMedia
                garment={item.garment}
                itemKey={itemKey}
                analysisKey={analysisKey}
                analysisSrc={analysisSrc}
                fallbackBox={primary?.foregroundBox}
                includeBodyBox={item.garment?.category === 'bags'}
                onRefreshSignature={onRefreshSignature}
                onMissingChange={handleMissingChange}
                onAnalysis={handleAnalysis}
              />
              <span className="outfit-collage__hit" aria-hidden="true" />
            </button>
          );
        }

        return (
          <div
            key={itemKey}
            className="outfit-collage__item"
            style={style}
            data-collage-index={index}
            data-emphasis={placement.emphasis}
            data-role={placement.role}
          >
            <CollageMedia
              garment={item.garment}
              itemKey={itemKey}
              analysisKey={analysisKey}
              analysisSrc={analysisSrc}
              fallbackBox={primary?.foregroundBox}
              includeBodyBox={item.garment?.category === 'bags'}
              onRefreshSignature={onRefreshSignature}
              onMissingChange={handleMissingChange}
              onAnalysis={handleAnalysis}
            />
          </div>
        );
      })}

      {missingEntries.length > 0 ? (
        <div
          className={`outfit-collage__missing${multi ? ' is-multi' : ''}${
            dense ? ' is-dense' : ''
          }${interactive ? ' is-interactive' : ''}`}
        >
          {missingEntries.map((entry) => (
            <span
              key={entry.itemKey}
              className="outfit-collage__fallback"
              title={entry.name}
              data-collage-label-index={interactive ? entry.index : undefined}
            >
              {shortLabel(entry.name, maxChars)}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
