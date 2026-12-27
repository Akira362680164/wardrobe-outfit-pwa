import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { OutfitLayoutMember } from '../contract';
import type { CollagePlacement } from '../utils/collageLayout';
import type { ScenePlan } from '../utils/collageScene';
import {
  parseTransformLinear,
  resolveStrictCollageHit,
  type CollageHitLayer,
  type PixelPoint,
} from '../utils/collageHitTest';
import {
  useCollageScene,
  type CollageSceneState,
  type JointCollageItem,
  type JointCollageScene,
  type JointMemberView,
} from './useCollageScene';

export type { JointCollageItem } from './useCollageScene';

export interface JointCollageProps {
  items: readonly JointCollageItem[];
  layoutMembers?: readonly OutfitLayoutMember[];
  variant?: 'main' | 'compact';
  interactive?: boolean;
  ariaLabel?: string;
  onItemClick?: (index: number, itemId: string) => void;
  onRefreshSignature?: () => unknown;
  firstBoardOnly?: boolean;
  restricted?: boolean;
  scope?: string;
}

type CollageStyle = CSSProperties & { '--rot': string };

interface JointHitLayer extends CollageHitLayer {
  img: HTMLImageElement;
  internalKey: string;
}

const BOARD_ASPECT_HEIGHT = 10 / 16;
const MAIN_ROLES: ReadonlySet<string> = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes']);
const MIN_BOARD_WIDTH_PX = 200;
const MIN_MAIN_SHORT_SIDE_PX = 24;
const MIN_DETAIL_SHORT_SIDE_PX = 2;

let hitCanvas: HTMLCanvasElement | null = null;

/** Read one pixel's alpha from the currently displayed image (no extra request). */
function readDomAlpha(img: HTMLImageElement, source: PixelPoint): number | null {
  try {
    if (!hitCanvas) {
      hitCanvas = document.createElement('canvas');
      hitCanvas.width = 1;
      hitCanvas.height = 1;
    }
    const ctx = hitCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(img, source.x, source.y, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3] ?? 0;
  } catch {
    hitCanvas = null;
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

function DecodedImage({ image }: { image: HTMLImageElement }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    el.replaceChildren(image);
    return () => { if (image.parentNode === el) image.remove(); };
  }, [image]);
  return <span ref={host} style={{ display: 'contents' }} />;
}

function shortSidePx(placement: CollagePlacement, boardWidth: number, member?: JointMemberView): number {
  const boardHeight = boardWidth * BOARD_ASPECT_HEIGHT;
  const box = member?.foreground;
  return Math.min((placement.w / 100) * boardWidth * (box?.w ?? 1),
    (placement.h / 100) * boardHeight * (box?.h ?? 1));
}

/** Snapshot one layer straight from the current frame's CSS floats. */
function readHitLayer(el: HTMLElement, index: number, internalKey: string): JointHitLayer | null {
  const img = el.querySelector<HTMLImageElement>('img.outfit-collage__image');
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  const style = getComputedStyle(el);
  const zIndex = Number.parseInt(style.zIndex || '0', 10) || 0;
  const matrix = parseTransformLinear(style.transform);
  const cssWidth = Number.parseFloat(style.width);
  const cssHeight = Number.parseFloat(style.height);
  const boxWidth = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : el.offsetWidth;
  const boxHeight = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : el.offsetHeight;
  if (!(boxWidth > 0) || !(boxHeight > 0)) return null;
  const rect = el.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return {
    index,
    zIndex,
    center: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    matrix,
    boxWidth,
    boxHeight,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
    hasImage: true,
    img,
    internalKey,
  };
}

function placeholderMessage(state: CollageSceneState, plan: ScenePlan | null, missingCount: number): string {
  if (state === 'restricted') return '暂无权限查看这套搭配';
  if (state === 'empty') return '暂无单品可展示';
  if (state === 'pending') return '正在加载搭配…';
  if (!plan) return '暂时无法完成排版，请稍后重试。';
  if (missingCount > 0) return '图片暂不可用，暂时无法展示拼贴。';
  return '暂无可展示的搭配。';
}

function degradedNotice(scene: JointCollageScene, plan: ScenePlan | null): string {
  if (!plan) return '暂时无法完成排版，请稍后重试。';
  if (scene.members.length === scene.missingCount && !scene.timedOut) return '图片暂不可用。';
  if (scene.failedCount > 0) {
    return scene.timedOut
      ? '图片加载较慢，可稍候或重试。'
      : '部分图片暂时无法加载。';
  }
  if (scene.missingCount > 0) return '仅展示有图单品。';
  if (scene.alphaDegraded) return '图片轮廓不清，可查看明细。';
  return '预览空间有限，请结合明细查看。';
}

export function JointOutfitCollage({
  items,
  layoutMembers,
  variant = 'main',
  interactive = false,
  ariaLabel,
  onItemClick,
  onRefreshSignature,
  firstBoardOnly,
  restricted = false,
  scope,
}: JointCollageProps) {
  const scene = useCollageScene(items, layoutMembers, {
    scope: scope ?? 'default',
    restricted,
    onRefreshSignature,
  });
  const { state, plan } = scene;
  const onItemClickRef = useRef(onItemClick);
  onItemClickRef.current = onItemClick;

  const showFirstOnly = firstBoardOnly ?? (variant === 'compact');
  const visibleBoards = plan ? (showFirstOnly ? plan.boards.slice(0, 1) : plan.boards) : [];
  const hasPlan = plan !== null;

  const boardsRef = useRef<HTMLDivElement | null>(null);
  const [boardWidth, setBoardWidth] = useState(0);
  useLayoutEffect(() => {
    const host = boardsRef.current;
    const board = host ? host.querySelector<HTMLElement>('.outfit-collage--joint') : null;
    if (!board) return undefined;
    const measure = () => {
      const width = board.getBoundingClientRect().width;
      setBoardWidth((prev) => (Math.abs(prev - width) < 0.25 ? prev : width));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(board);
    return () => observer.disconnect();
  }, [state, plan, visibleBoards.length]);

  const shownIndices = new Set<number>();
  const tinyIndices = new Set<number>();
  let mainShortSide = Number.POSITIVE_INFINITY;
  if (plan) {
    for (const board of visibleBoards) {
      for (const placement of board.placements) {
        shownIndices.add(placement.itemIndex);
        if (boardWidth > 0) {
          const side = shortSidePx(placement, boardWidth, scene.members[placement.itemIndex]);
          if (side < MIN_DETAIL_SHORT_SIDE_PX) tinyIndices.add(placement.itemIndex);
          if (MAIN_ROLES.has(placement.role)) mainShortSide = Math.min(mainShortSide, side);
        }
      }
    }
  }
  const totalCount = scene.members.length;
  const remainingCount = hasPlan ? Math.max(0, totalCount - scene.missingCount - shownIndices.size) : 0;
  const tinyCount = tinyIndices.size;

  const showPlan = state === 'ready' || state === 'degraded';
  const onBoardInteractive =
    interactive &&
    showPlan &&
    visibleBoards.length > 0 &&
    !scene.alphaDegraded &&
    boardWidth >= MIN_BOARD_WIDTH_PX &&
    // The compact-card guard must not turn a full-size replace sheet
    // into a read-only picture just because a side-view shoe is thin.
    (variant === 'main' || mainShortSide >= MIN_MAIN_SHORT_SIDE_PX);
  const showMemberEntry = interactive && showPlan;
  const offBoardMembers = showMemberEntry &&
    (!onBoardInteractive || mainShortSide < MIN_MAIN_SHORT_SIDE_PX);

  const activate = (index: number, internalKey: string, allowMissing: boolean) => {
    const member = scene.members[index];
    // Re-check the current id/kind before calling back.
    if (!member || member.internalKey !== internalKey || items[index]?.id !== member.id) return;
    if (member.missing && !allowMissing) return;
    onItemClickRef.current?.(member.index, member.id);
  };

  const handleBoardClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!onBoardInteractive || event.detail <= 0) return;
    const board = event.currentTarget;
    const rect = board.getBoundingClientRect();
    // ResizeObserver updates state after layout. During that single frame
    // a now-compact board can still have the previous button elements.
    if (rect.width < MIN_BOARD_WIDTH_PX || rect.height <= 0) {
      event.stopPropagation();
      return;
    }
    if (event.clientX < rect.left || event.clientX >= rect.right ||
        event.clientY < rect.top || event.clientY >= rect.bottom) return;
    const layers: JointHitLayer[] = [];
    const elements = board.querySelectorAll<HTMLElement>('.outfit-collage__item--joint-hit[data-collage-index]');
    elements.forEach((el) => {
      const index = Number(el.dataset.collageIndex);
      const member = scene.members[index];
      if (!member) return;
      const layer = readHitLayer(el, index, member.internalKey);
      if (layer) layers.push(layer);
    });
    // Pointer/touch activation is handled only here; the native button click
    // (keyboard/Enter/Space, detail === 0) is allowed to bubble normally.
    event.stopPropagation();
    const hit = resolveStrictCollageHit(
      { x: event.clientX, y: event.clientY },
      layers,
      (layer, source) => readDomAlpha(layer.img, source),
    );
    if (!hit) return;
    const target = layers.find((layer) => layer.index === hit.index);
    if (target) activate(target.index, target.internalKey, false);
  };

  const boardClassName = `outfit-collage outfit-collage--${variant} outfit-collage--joint`;
  const interactiveBoardClassName = `${boardClassName} is-interactive`;
  const renderMemberButton = (member: JointMemberView) => (
    <button
      key={member.internalKey}
      type="button"
      className="outfit-collage-joint__member"
      aria-label={member.missing ? `选择 ${member.name}（缺少图片）` : `选择 ${member.name}`}
      onClick={() => activate(member.index, member.internalKey, true)}
    >
      <span className="outfit-collage-joint__member-name">{member.name}</span>
      {member.missing ? <span className="outfit-collage-joint__member-tag">缺图</span> : null}
    </button>
  );

  return (
    <div
      className={`outfit-collage-joint outfit-collage-joint--${variant}${
        onBoardInteractive ? ' is-board-interactive' : ''
      }${offBoardMembers ? ' is-member-entry' : ''}`}
      data-state={state}
      role={interactive ? 'group' : undefined}
      aria-label={interactive ? (restricted ? '搭配拼贴' : ariaLabel ?? '单品拼贴') : undefined}
      aria-busy={state === 'pending' ? true : undefined}
    >
      <div ref={boardsRef} className="outfit-collage-joint__boards">
        {showPlan && plan && visibleBoards.length > 0 ? (
          visibleBoards.map((board, boardIndex) => (
            <div
              key={`${board.topology}-${boardIndex}`}
              className={onBoardInteractive ? interactiveBoardClassName : boardClassName}
              data-state={state}
              data-topology={board.topology}
              data-scale={plan.scale !== undefined ? String(plan.scale) : undefined}
              aria-hidden={onBoardInteractive ? undefined : true}
              onClickCapture={onBoardInteractive ? handleBoardClickCapture : undefined}
            >
              {[...board.placements].sort((a, b) => a.itemIndex - b.itemIndex).map((placement) => {
                const member = scene.members[placement.itemIndex];
                if (!member || member.missing || !member.image) return null;
                const style = placementStyle(placement);
                if (onBoardInteractive) {
                  return (
                    <button
                      key={member.internalKey}
                      type="button"
                      className="outfit-collage__item outfit-collage__item--joint-hit"
                      style={style}
                      data-collage-index={placement.itemIndex}
                      data-role={placement.role}
                      data-z={placement.z}
                      aria-label={`选择 ${member.name}`}
                      onClick={(event) => {
                        if (event.detail !== 0) return;
                        activate(member.index, member.internalKey, false);
                      }}
                    >
                      <DecodedImage image={member.image} />
                    </button>
                  );
                }
                return (
                  <div
                    key={member.internalKey}
                    className="outfit-collage__item"
                    style={style}
                    data-collage-index={placement.itemIndex}
                    data-role={placement.role}
                    data-z={placement.z}
                  >
                    <DecodedImage image={member.image} />
                  </div>
                );
              })}
            </div>
          ))
        ) : (
          <div className={boardClassName} data-state={state}>
            <p className="outfit-collage-joint__message" role={state === 'pending' ? 'status' : undefined}>
              {placeholderMessage(state, plan, scene.missingCount)}
            </p>
          </div>
        )}
      </div>

      {showPlan ? (
        <div className="outfit-collage-joint__meta">
          {(!interactive || remainingCount > 0 || scene.missingCount > 0 || tinyCount > 0) && (
            <p className="outfit-collage-joint__note">
              {!interactive && <span>共 {totalCount} 件</span>}
              {remainingCount > 0 ? <span>另有 {remainingCount} 件</span> : null}
              {scene.missingCount > 0 ? <span>缺图 {scene.missingCount} 件</span> : null}
              {tinyCount > 0 ? <span>{tinyCount} 件小物请看明细</span> : null}
            </p>
          )}
          {state === 'degraded' ? (
            <p className="outfit-collage-joint__notice">{degradedNotice(scene, plan)}</p>
          ) : null}
          {interactive && scene.canRetry ? (
            <button type="button" className="outfit-collage-joint__retry" onClick={scene.retry}>
              重新加载
            </button>
          ) : null}
          {showMemberEntry ? (
            <details className="outfit-collage-joint__details">
              <summary className="outfit-collage-joint__summary">
                {offBoardMembers && variant === 'main' ? '选择单品' : '单品明细'}（{totalCount} 件）
              </summary>
              <div className="outfit-collage-joint__member-list">{scene.members.map(renderMemberButton)}</div>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
