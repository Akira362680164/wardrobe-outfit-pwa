/**
 * Independent synthetic-geometry oracle for the transparent-collage acceptance
 * rules (M1). Pure TypeScript, deterministic, no production imports.
 *
 * Conventions
 * - Board coordinates are logical board pixels (default 160x100, 16:10, r=10).
 * - A placement is a frame {x,y,w,h,rot,z}; the image is object-fit: contain
 *   fitted into that frame and rotated clockwise around the frame centre.
 * - Foreground boundary uses rendered alpha > alphaBoundary (default 8).
 * - Occlusion uses front-layer rendered alpha >= alphaOcclusion (default 80).
 * - Visibility is (visible own solid pixels) / (all own solid pixels, including clipped ones)
 *   against the OR-union of every front layer (z greater), never pairwise AABB.
 * - H1 integrity/conservation, H2 full-alpha rounded-board bounds,
 *   H3 frozen natural scale + single sceneScale + layer order,
 *   H4 visibility thresholds, H5 composition/compactness,
 *   H6 semantic key regions/anchors + DOM/state/hit mock audit.
 */

export type OracleRole =
  | 'outer'
  | 'top'
  | 'one_piece'
  | 'bottom'
  | 'shoes'
  | 'bag'
  | 'accessory'
  | 'hat'
  | 'other';

export type OracleGroup = 'upper' | 'lower' | 'one_piece' | 'feet' | 'bag' | 'accessory';
export type PrincipalAxis = 'width' | 'height';
export type AnchorRelation = 'below' | 'above' | 'left-of' | 'right-of';

export interface OracleBoard {
  width: number;
  height: number;
  cornerRadius: number;
}

export interface OracleRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OracleAlphaImage {
  key: string;
  width: number;
  height: number;
  /** Row-major alpha samples 0..255. */
  alpha: ArrayLike<number>;
}

export interface FrozenNatural {
  principalAxis: PrincipalAxis;
  /** Natural principal length R at sceneScale=1, in board pixels. */
  principalLength: number;
}

export interface OracleKeyRegion {
  name: string;
  /** Normalized source-image rectangle [0,1]. */
  rect: OracleRegion;
}

export interface OracleAnchorRequirement {
  referenceId: string;
  relation: AnchorRelation;
  marginPx?: number;
}

export interface OracleEntity {
  id: string;
  role: OracleRole;
  group: OracleGroup;
  natural: FrozenNatural;
  /** null means missing/unreadable image. */
  image: OracleAlphaImage | null;
  /** Explicit same-region layer number; larger is nearer the viewer. */
  layer?: { region: string; order: number };
  /** Default lower-body semantic: base layers (leggings) sit behind outer lowers. */
  baseLayer?: boolean;
  bagClass?: 'large' | 'medium' | 'small';
  edgeHugging?: boolean;
  /** Dense bag/body region; bridge checks ignore straps/handles outside it. */
  bodyRegion?: OracleRegion;
  keyRegions?: readonly OracleKeyRegion[];
  /** Normalized source anchor point; defaults to image centre. */
  anchor?: { x: number; y: number };
  anchorRequirement?: OracleAnchorRequirement;
}

export interface OraclePlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  overflowHidden?: boolean;
  clipPath?: boolean;
}

export interface OracleReported {
  visibility?: Readonly<Record<string, number | null | undefined>>;
  memberCount?: number;
  measurableCount?: number;
  minMain?: number | null;
  minBag?: number | null;
  worstAccessory?: number | null;
  overallOk?: boolean;
  incomplete?: boolean;
  missing?: readonly string[];
  declaredNatural?: Readonly<Record<string, FrozenNatural>>;
  sceneScale?: number;
}

export interface OracleScene {
  id: string;
  outfitId?: string;
  continuation?: string;
  board?: OracleBoard;
  entities: readonly OracleEntity[];
  placements: Readonly<Record<string, OraclePlacement | undefined>>;
  /** Explicit expected roster; lets H1 detect an item dropped from entities+placements. */
  expectedIds?: readonly string[];
  /** Immutable cross-combination baseline for frozen R. */
  frozenCatalog?: Readonly<Record<string, FrozenNatural>>;
  reported?: OracleReported;
  options?: Partial<OracleOptions>;
}

export interface OracleOptions {
  alphaBoundary: number;
  alphaOcclusion: number;
  minMainVisibility: number;
  minBagVisibility: number;
  minAccessoryVisibility: number;
  minKeyVisibility: number;
  minKeyVisibilityAccessory: number;
  upperOverlapBand: readonly [number, number];
  lowerOverlapBand: readonly [number, number];
  gapTargetFrac: number;
  gapFailFrac: number;
  minContactSupportPx: number;
  maxInternalEmptyBandFrac: number;
  edgeHugMaxFrac: number;
  reportedVisibilityTolerance: number;
  scaleTolerance: number;
  domTransformTolerancePx: number;
}

export const ORACLE_BOARD: OracleBoard = { width: 160, height: 100, cornerRadius: 10 };

export const DEFAULT_ORACLE_OPTIONS: OracleOptions = {
  alphaBoundary: 8,
  alphaOcclusion: 80,
  minMainVisibility: 0.6,
  minBagVisibility: 0.9,
  minAccessoryVisibility: 0.45,
  minKeyVisibility: 0.65,
  minKeyVisibilityAccessory: 0.45,
  upperOverlapBand: [0.12, 0.26],
  lowerOverlapBand: [0.1, 0.3],
  gapTargetFrac: 0.03,
  gapFailFrac: 0.05,
  minContactSupportPx: 4,
  maxInternalEmptyBandFrac: 0.06,
  edgeHugMaxFrac: 0.1,
  reportedVisibilityTolerance: 0.01,
  scaleTolerance: 1e-6,
  domTransformTolerancePx: 0.01,
};

export interface ItemMeasurement {
  id: string;
  role: OracleRole;
  group: OracleGroup;
  measurable: boolean;
  unreadableReason: string | null;
  visibility: number | null;
  keyVisibility: Record<string, number | null>;
  visiblePx: number;
  totalPx: number;
  clippedPx: number;
  actualPrincipalLength: number | null;
  principalRatio: number | null;
  frozenNatural: FrozenNatural | null;
  z: number | null;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

export interface LinkMetric {
  link: string;
  status: 'ok' | 'soft' | 'fail' | 'unsupported' | 'occluded' | 'missing';
  gapPx: number | null;
  gapFrac: number | null;
  supportPx: number;
  bagBodyOnly: boolean;
}

export interface SceneMetrics {
  items: Record<string, ItemMeasurement>;
  memberCount: number;
  presentCount: number;
  measurableCount: number;
  complete: boolean;
  worstMain: number | null;
  worstBag: number | null;
  worstAccessory: number | null;
  sceneScale: number | null;
  scaleSpread: number;
  scaleRatios: Record<string, number>;
  links: LinkMetric[];
  sameGroupOverlaps: Array<{
    group: 'upper' | 'lower';
    a: string;
    b: string;
    ratio: number;
    visiblePx: number;
    supportPx: number;
  }>;
  effectiveOverlapPairs: number;
  maxInternalEmptyRowPx: number;
  maxInternalEmptyColPx: number;
}

export interface OracleViolation {
  code: string;
  check: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6';
  message: string;
  entityId?: string;
  data?: Record<string, unknown>;
}

export interface OracleEvaluation {
  sceneId: string;
  ok: boolean;
  violations: OracleViolation[];
  metrics: SceneMetrics;
}

export interface OracleSetEvaluation {
  ok: boolean;
  scenes: OracleEvaluation[];
  violations: OracleViolation[];
  crossSceneViolations: OracleViolation[];
}

export type DomMatrix = readonly [number, number, number, number, number, number];

export interface DomMockLayer {
  id: string;
  placement: OraclePlacement;
  /** Current asset expected to be painted by logical placement. */
  image: OracleAlphaImage | null;
  dom: {
    boxWidth: number;
    boxHeight: number;
    naturalWidth: number;
    naturalHeight: number;
    matrix: DomMatrix;
    zIndex: number;
    overflowHidden?: boolean;
  };
  state: {
    accountId: string;
    imageKey: string | null;
    hasImage: boolean;
  };
}

export interface DomAuditSample {
  pointer: { x: number; y: number };
  observedHitId: string | null;
  account: { id: string; allowedImageKeys: readonly string[] };
  layers: readonly DomMockLayer[];
  options?: Partial<OracleOptions>;
}

const MAIN_ROLES: ReadonlySet<OracleRole> = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes']);

function roleCategory(role: OracleRole): 'main' | 'bag' | 'accessory' {
  if (MAIN_ROLES.has(role)) return 'main';
  if (role === 'bag') return 'bag';
  return 'accessory';
}

function resolveOptions(partial?: Partial<OracleOptions>): OracleOptions {
  return { ...DEFAULT_ORACLE_OPTIONS, ...(partial ?? {}) };
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isValidAlphaImage(image: OracleAlphaImage | null | undefined): image is OracleAlphaImage {
  if (!image) return false;
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height)) return false;
  if (image.width <= 0 || image.height <= 0) return false;
  return image.alpha.length === image.width * image.height;
}

function isValidPlacement(p: OraclePlacement | null | undefined): p is OraclePlacement {
  if (!p) return false;
  return [p.x, p.y, p.w, p.h, p.rot, p.z].every((v) => typeof v === 'number' && Number.isFinite(v)) && p.w > 0 && p.h > 0;
}

function sameNatural(a: FrozenNatural, b: FrozenNatural): boolean {
  if (a.principalAxis !== b.principalAxis) return false;
  const scale = Math.max(1, Math.abs(a.principalLength), Math.abs(b.principalLength));
  return Math.abs(a.principalLength - b.principalLength) <= 1e-6 * scale;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function inRoundedBoard(x: number, y: number, board: OracleBoard = ORACLE_BOARD): boolean {
  const { width, height, cornerRadius } = board;
  if (x < 0 || y < 0 || x > width || y > height) return false;
  const r = Math.max(0, cornerRadius);
  if (r <= 0) return true;
  const cx = x < r ? r : x > width - r ? width - r : x;
  const cy = y < r ? r : y > height - r ? height - r : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r + 1e-9;
}

export function forwardPoint(
  image: OracleAlphaImage,
  placement: OraclePlacement,
  sourceX: number,
  sourceY: number,
): { x: number; y: number } | null {
  if (!isValidAlphaImage(image) || !isValidPlacement(placement)) return null;
  const k = Math.min(placement.w / image.width, placement.h / image.height);
  if (!(k > 0) || !Number.isFinite(k)) return null;
  const rad = (placement.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = placement.x + placement.w / 2;
  const cy = placement.y + placement.h / 2;
  const lx = (sourceX - image.width / 2) * k;
  const ly = (sourceY - image.height / 2) * k;
  return { x: cx + cos * lx - sin * ly, y: cy + sin * lx + cos * ly };
}

interface WorkingLayer {
  index: number;
  entity: OracleEntity;
  frozen: FrozenNatural;
  placement: OraclePlacement | null;
  validPlacement: boolean;
  image: OracleAlphaImage | null;
  imageValid: boolean;
  readable: boolean;
  placementIssue: string | null;
  imageIssue: string | null;
  reason: string | null;
  k: number | null;
  grid: Uint8Array | null;
  bodyGrid: Uint8Array | null;
  bodyUsesRegion: boolean;
  keyGrids: Array<{ name: string; grid: Uint8Array; totalPx: number }>;
  keyVisibility: Record<string, number | null>;
  totalPx: number;
  visiblePx: number;
  visibility: number | null;
  clippedPx: number;
  actualPrincipalLength: number | null;
  principalRatio: number | null;
  z: number | null;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

interface SceneComputation {
  board: OracleBoard;
  opts: OracleOptions;
  expectedIds: string[];
  entityById: Map<string, OracleEntity>;
  layers: WorkingLayer[];
  layerById: Map<string, WorkingLayer>;
  metrics: SceneMetrics;
}

function isMeasurableLayer(layer: WorkingLayer): boolean {
  return layer.readable && layer.validPlacement && layer.grid !== null && layer.totalPx > 0 && layer.z !== null;
}

interface PairContact {
  kind: 'none' | 'overlap' | 'weak-overlap' | 'occluded-overlap' | 'gap';
  gapPx: number;
  supportPx: number;
  rawOverlapPx: number;
  visibleOverlapPx: number;
  hiddenOverlapPx: number;
  supported: boolean;
}

const NO_CONTACT: PairContact = {
  kind: 'none',
  gapPx: Number.POSITIVE_INFINITY,
  supportPx: 0,
  rawOverlapPx: 0,
  visibleOverlapPx: 0,
  hiddenOverlapPx: 0,
  supported: false,
};

function computeComposition(
  layers: readonly WorkingLayer[],
  activeLayers: readonly WorkingLayer[],
  board: OracleBoard,
  opts: OracleOptions,
): Pick<
  SceneMetrics,
  'links' | 'sameGroupOverlaps' | 'effectiveOverlapPairs' | 'maxInternalEmptyRowPx' | 'maxInternalEmptyColPx'
> {
  const W = board.width;
  const H = board.height;
  const N = W * H;
  const boundary = opts.alphaBoundary;
  const occlusion = opts.alphaOcclusion;
  const minSupport = opts.minContactSupportPx;
  const measurableLayers = layers.filter(isMeasurableLayer);
  const contactCache = new Map<string, PairContact>();

  function boundaryPoints(grid: Uint8Array): Array<{ x: number; y: number; p: number }> {
    const pts: Array<{ x: number; y: number; p: number }> = [];
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const p = y * W + x;
        if (grid[p]! <= boundary) continue;
        const edge =
          x === 0 ||
          y === 0 ||
          x === W - 1 ||
          y === H - 1 ||
          grid[p - 1]! <= boundary ||
          grid[p + 1]! <= boundary ||
          grid[p - W]! <= boundary ||
          grid[p + W]! <= boundary;
        if (edge) pts.push({ x, y, p });
      }
    }
    return pts;
  }

  function contactBetween(a: WorkingLayer, b: WorkingLayer, bodyA: boolean, bodyB: boolean): PairContact {
    const gridA = bodyA && a.bodyGrid ? a.bodyGrid : a.grid;
    const gridB = bodyB && b.bodyGrid ? b.bodyGrid : b.grid;
    if (!gridA || !gridB || a.z === null || b.z === null) return NO_CONTACT;
    const third = measurableLayers.filter((c) => c !== a && c !== b && c.z! > Math.min(a.z!, b.z!));
    let raw = 0;
    let visible = 0;
    let minX = W;
    let maxX = -1;
    let minY = H;
    let maxY = -1;
    for (let p = 0; p < N; p += 1) {
      if (gridA[p]! <= boundary || gridB[p]! <= boundary) continue;
      raw += 1;
      let covered = false;
      for (const c of third) {
        if (c.grid![p]! >= occlusion) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      visible += 1;
      const x = p % W;
      const y = (p - x) / W;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (raw > 0) {
      const support = visible > 0 ? Math.min(visible, Math.max(maxX - minX + 1, maxY - minY + 1)) : 0;
      if (visible === 0) {
        return {
          kind: 'occluded-overlap',
          gapPx: 0,
          supportPx: 0,
          rawOverlapPx: raw,
          visibleOverlapPx: 0,
          hiddenOverlapPx: raw,
          supported: false,
        };
      }
      return {
        kind: support >= minSupport ? 'overlap' : 'weak-overlap',
        gapPx: 0,
        supportPx: support,
        rawOverlapPx: raw,
        visibleOverlapPx: visible,
        hiddenOverlapPx: raw - visible,
        supported: support >= minSupport,
      };
    }
    // Compare the supported parts of both visible edges. Two isolated
    // points must never count as an entire intervening segment.
    const exposed = (grid: Uint8Array, layer: WorkingLayer) => boundaryPoints(grid)
      .filter(pt => !measurableLayers.some(c =>
        c !== layer && c.z! > layer.z! && c.grid![pt.p]! >= occlusion));
    const ptsA = exposed(gridA, a);
    const ptsB = exposed(gridB, b);
    const shorter = Math.min(ptsA.length, ptsB.length);
    if (!shorter) return NO_CONTACT;
    const need = Math.ceil(shorter < minSupport ? .25 * shorter : Math.max(minSupport, Math.min(12, .06 * shorter)));
    const directed = (from: typeof ptsA, to: typeof ptsB) => {
      const distances = from.map(p => {
        let d2 = Infinity;
        for (const q of to) d2 = Math.min(d2, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
        return Math.sqrt(d2);
      }).sort((x, y) => x - y);
      return distances[need - 1]!;
    };
    const gapPx = Math.max(directed(ptsA, ptsB), directed(ptsB, ptsA));
    return { kind: 'gap', gapPx, supportPx: need, rawOverlapPx: 0, visibleOverlapPx: 0,
      hiddenOverlapPx: 0, supported: Number.isFinite(gapPx) };
  }

  function getContact(a: WorkingLayer, b: WorkingLayer, bodyA: boolean, bodyB: boolean): PairContact {
    const first = a.index <= b.index ? a : b;
    const second = a.index <= b.index ? b : a;
    const firstBody = a.index <= b.index ? bodyA : bodyB;
    const secondBody = a.index <= b.index ? bodyB : bodyA;
    const key = `${first.index}:${second.index}:${firstBody ? 1 : 0}:${secondBody ? 1 : 0}`;
    const cached = contactCache.get(key);
    if (cached) return cached;
    const result = contactBetween(first, second, firstBody, secondBody);
    contactCache.set(key, result);
    return result;
  }

  const sameGroupOverlaps: SceneMetrics['sameGroupOverlaps'] = [];
  for (const groupName of ['upper', 'lower'] as const) {
    const members = activeLayers.filter((l) => l.entity.group === groupName);
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        const a = members[i]!;
        const b = members[j]!;
        const contact = getContact(a, b, false, false);
        const ratio =
          contact.kind === 'overlap' && contact.supported
            ? contact.visibleOverlapPx / Math.max(1, Math.min(a.totalPx, b.totalPx))
            : 0;
        sameGroupOverlaps.push({
          group: groupName,
          a: a.entity.id,
          b: b.entity.id,
          ratio,
          visiblePx: contact.visibleOverlapPx,
          supportPx: contact.supportPx,
        });
      }
    }
  }

  let effectiveOverlapPairs = 0;
  for (let i = 0; i < activeLayers.length; i += 1) {
    for (let j = i + 1; j < activeLayers.length; j += 1) {
      const contact = getContact(activeLayers[i]!, activeLayers[j]!, false, false);
      if (contact.kind === 'overlap' && contact.supported) effectiveOverlapPairs += 1;
    }
  }

  const links: LinkMetric[] = [];
  function evaluateLink(
    link: string,
    groupA: readonly WorkingLayer[],
    groupB: readonly WorkingLayer[],
    bagLink: boolean,
  ): LinkMetric {
    const bodyFlag = (layer: WorkingLayer) =>
      bagLink && layer.entity.role === 'bag' && layer.entity.bodyRegion !== undefined;
    const bagBodyOnly = groupA.some(bodyFlag) || groupB.some(bodyFlag);
    let best: { gapPx: number; supportPx: number } | null = null;
    let occluded = false;
    let weak: { gapPx: number; supportPx: number } | null = null;
    let minGapAny = Number.POSITIVE_INFINITY;
    for (const a of groupA) {
      for (const b of groupB) {
        if (a === b) continue;
        const contact = getContact(a, b, bodyFlag(a), bodyFlag(b));
        if (contact.kind === 'none') continue;
        if (contact.kind === 'occluded-overlap') {
          occluded = true;
          minGapAny = Math.min(minGapAny, 0);
          continue;
        }
        if (contact.kind === 'weak-overlap') {
          if (!weak) weak = { gapPx: 0, supportPx: contact.supportPx };
          minGapAny = Math.min(minGapAny, 0);
          continue;
        }
        if (contact.kind === 'overlap' && contact.supported) {
          if (!best || contact.gapPx < best.gapPx) best = { gapPx: 0, supportPx: contact.supportPx };
          continue;
        }
        if (contact.kind === 'gap') {
          minGapAny = Math.min(minGapAny, contact.gapPx);
          if (contact.supported) {
            if (!best || contact.gapPx < best.gapPx) best = { gapPx: contact.gapPx, supportPx: contact.supportPx };
          } else if (!weak) {
            weak = { gapPx: contact.gapPx, supportPx: contact.supportPx };
          }
        }
      }
    }
    if (best) {
      const gapFrac = best.gapPx / board.width;
      const status: LinkMetric['status'] =
        gapFrac > opts.gapFailFrac + 1e-12 ? 'fail' : gapFrac > opts.gapTargetFrac + 1e-12 ? 'soft' : 'ok';
      return { link, status, gapPx: best.gapPx, gapFrac, supportPx: best.supportPx, bagBodyOnly };
    }
    if (occluded) {
      return {
        link,
        status: 'occluded',
        gapPx: Number.isFinite(minGapAny) ? minGapAny : null,
        gapFrac: Number.isFinite(minGapAny) ? minGapAny / board.width : null,
        supportPx: 0,
        bagBodyOnly,
      };
    }
    if (weak && weak.gapPx / board.width <= opts.gapFailFrac + 1e-12) {
      return {
        link,
        status: 'unsupported',
        gapPx: weak.gapPx,
        gapFrac: weak.gapPx / board.width,
        supportPx: weak.supportPx,
        bagBodyOnly,
      };
    }
    const finite = Number.isFinite(minGapAny);
    return {
      link,
      status: 'missing',
      gapPx: finite ? minGapAny : null,
      gapFrac: finite ? minGapAny / board.width : null,
      supportPx: weak?.supportPx ?? 0,
      bagBodyOnly,
    };
  }

  const byGroup = (group: OracleGroup) => activeLayers.filter((l) => l.entity.group === group);
  const upper = byGroup('upper');
  const lower = byGroup('lower');
  const onePiece = byGroup('one_piece');
  const feet = byGroup('feet');
  const bags = byGroup('bag');
  const largeBags = bags.filter((l) => l.entity.bagClass === 'large');
  if (largeBags.length > 0) {
    for (const bag of largeBags) {
      const prefix = largeBags.length === 1 ? 'bag' : `bag:${bag.entity.id}`;
      if (upper.length) links.push(evaluateLink(`${prefix}-upper`, [bag], upper, true));
      if (lower.length) links.push(evaluateLink(`${prefix}-lower`, [bag], lower, true));
      if (onePiece.length) links.push(evaluateLink(`${prefix}-one_piece`, [bag], onePiece, true));
    }
  } else {
    if (upper.length && lower.length) links.push(evaluateLink('upper-lower', upper, lower, false));
    if (upper.length && onePiece.length) links.push(evaluateLink('upper-one_piece', upper, onePiece, false));
    if (onePiece.length && lower.length) links.push(evaluateLink('one_piece-lower', onePiece, lower, false));
  }
  if (feet.length) {
    if (lower.length) links.push(evaluateLink('shoes-lower', feet, lower, false));
    else if (onePiece.length) links.push(evaluateLink('shoes-one_piece', feet, onePiece, false));
    else if (upper.length) links.push(evaluateLink('shoes-upper', feet, upper, false));
  }

  const union = new Uint8Array(N);
  let any = false;
  let minX = W;
  let maxX = -1;
  let minY = H;
  let maxY = -1;
  for (const layer of activeLayers) {
    const g = layer.grid!;
    for (let p = 0; p < N; p += 1) {
      if (g[p]! <= boundary || union[p] !== 0) continue;
      union[p] = 1;
      any = true;
      const x = p % W;
      const y = (p - x) / W;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  let maxInternalEmptyRowPx = 0;
  let maxInternalEmptyColPx = 0;
  if (any) {
    let run = 0;
    for (let y = minY; y <= maxY; y += 1) {
      let occupied = false;
      for (let x = minX; x <= maxX; x += 1) {
        if (union[y * W + x] !== 0) {
          occupied = true;
          break;
        }
      }
      if (occupied) run = 0;
      else {
        run += 1;
        if (run > maxInternalEmptyRowPx) maxInternalEmptyRowPx = run;
      }
    }
    run = 0;
    for (let x = minX; x <= maxX; x += 1) {
      let occupied = false;
      for (let y = minY; y <= maxY; y += 1) {
        if (union[y * W + x] !== 0) {
          occupied = true;
          break;
        }
      }
      if (occupied) run = 0;
      else {
        run += 1;
        if (run > maxInternalEmptyColPx) maxInternalEmptyColPx = run;
      }
    }
  }

  return {
    links,
    sameGroupOverlaps,
    effectiveOverlapPairs,
    maxInternalEmptyRowPx,
    maxInternalEmptyColPx,
  };
}

function computeScene(scene: OracleScene): SceneComputation {
  const board = scene.board ?? ORACLE_BOARD;
  const opts = resolveOptions(scene.options);
  const W = board.width;
  const H = board.height;
  const N = W * H;
  const boundary = opts.alphaBoundary;
  const occlusion = opts.alphaOcclusion;
  const entityById = new Map<string, OracleEntity>();
  for (const entity of scene.entities) entityById.set(entity.id, entity);

  const layers: WorkingLayer[] = [];
  for (let index = 0; index < scene.entities.length; index += 1) {
    const entity = scene.entities[index]!;
    const frozen = scene.frozenCatalog?.[entity.id] ?? entity.natural;
    const rawPlacement = hasOwn(scene.placements, entity.id) ? scene.placements[entity.id] : undefined;
    const placementIssue = !rawPlacement ? 'missing-placement' : !isValidPlacement(rawPlacement) ? 'invalid-placement' : null;
    const validPlacement = placementIssue === null;
    const image = entity.image;
    const imageValid = isValidAlphaImage(image);
    let imageIssue: string | null = null;
    if (!image) imageIssue = 'missing-image';
    else if (!imageValid) imageIssue = 'invalid-image';
    let readable = false;
    let count = 0;
    let minSX = 0;
    let minSY = 0;
    let maxSX = 0;
    let maxSY = 0;
    if (imageValid) {
      minSX = image.width;
      minSY = image.height;
      maxSX = -1;
      maxSY = -1;
      for (let sy = 0; sy < image.height; sy += 1) {
        for (let sx = 0; sx < image.width; sx += 1) {
          const a = image.alpha[sy * image.width + sx] ?? 0;
          if (a <= boundary) continue;
          count += 1;
          if (sx < minSX) minSX = sx;
          if (sx > maxSX) maxSX = sx;
          if (sy < minSY) minSY = sy;
          if (sy > maxSY) maxSY = sy;
        }
      }
      readable = count > 0;
      if (!readable) imageIssue = 'empty-alpha';
    }
    const layer: WorkingLayer = {
      index,
      entity,
      frozen,
      placement: rawPlacement && validPlacement ? rawPlacement : rawPlacement ?? null,
      validPlacement,
      image: image ?? null,
      imageValid,
      readable,
      placementIssue,
      imageIssue,
      reason: placementIssue ?? imageIssue,
      k: null,
      grid: null,
      bodyGrid: null,
      bodyUsesRegion: Boolean(entity.bodyRegion),
      keyGrids: [],
      keyVisibility: {},
      totalPx: 0,
      visiblePx: 0,
      visibility: null,
      clippedPx: 0,
      actualPrincipalLength: null,
      principalRatio: null,
      z: rawPlacement && validPlacement ? rawPlacement.z : null,
      bbox: null,
    };
    layers.push(layer);
    if (!validPlacement || !imageValid || !readable || !rawPlacement || !image) continue;

    const k = Math.min(rawPlacement.w / image.width, rawPlacement.h / image.height);
    if (!(k > 0) || !Number.isFinite(k)) {
      layer.reason = 'invalid-scale';
      continue;
    }
    layer.k = k;
    const rad = (rawPlacement.rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = rawPlacement.x + rawPlacement.w / 2;
    const cy = rawPlacement.y + rawPlacement.h / 2;

    // Rasterize the full rotated image including the part outside the board.
    // F (>8) guards bounds; M (>=80) defines both sides of the visibility fraction.
    const rx = (Math.abs(cos) * image.width + Math.abs(sin) * image.height) * k / 2;
    const ry = (Math.abs(sin) * image.width + Math.abs(cos) * image.height) * k / 2;
    const span = frozen.principalAxis === 'width' ? maxSX - minSX + 1 : maxSY - minSY + 1;
    layer.actualPrincipalLength = span * k;
    layer.principalRatio =
      Number.isFinite(frozen.principalLength) && frozen.principalLength > 0
        ? layer.actualPrincipalLength / frozen.principalLength
        : null;

    const grid = new Uint8Array(N);
    const srcIdx = new Int32Array(N);
    srcIdx.fill(-1);
    let totalPx = 0;
    let bMinX = W;
    let bMinY = H;
    let bMaxX = -1;
    let bMaxY = -1;
    for (let py = Math.floor(cy - ry); py < Math.ceil(cy + ry); py += 1) {
      const by = py + .5;
      for (let px = Math.floor(cx - rx); px < Math.ceil(cx + rx); px += 1) {
        const bx = px + 0.5;
        const dx = bx - cx;
        const dy = by - cy;
        const lx = cos * dx + sin * dy;
        const ly = -sin * dx + cos * dy;
        const u = lx / k + image.width / 2;
        const v = ly / k + image.height / 2;
        if (u < 0 || u >= image.width || v < 0 || v >= image.height) continue;
        const sx = Math.floor(u);
        const sy = Math.floor(v);
        const a = image.alpha[sy * image.width + sx] ?? 0;
        if (a <= boundary) continue;
        const inside = inRoundedBoard(bx, by, board);
        if (!inside) layer.clippedPx += 1;
        if (a < occlusion) continue;
        totalPx += 1;
        if (!inside) continue;
        const p = py * W + px;
        grid[p] = Math.min(255, a);
        srcIdx[p] = sy * image.width + sx;
        bMinX = Math.min(bMinX, px);
        bMaxX = Math.max(bMaxX, px);
        bMinY = Math.min(bMinY, py);
        bMaxY = Math.max(bMaxY, py);
      }
    }
    layer.grid = grid;
    layer.totalPx = totalPx;
    layer.bbox = bMaxX >= bMinX ? { minX: bMinX, minY: bMinY, maxX: bMaxX, maxY: bMaxY } : null;

    const regionGrid = (region: OracleRegion): { grid: Uint8Array; totalPx: number } => {
      const out = new Uint8Array(N);
      let regionTotal = 0;
      for (let p = 0; p < N; p += 1) {
        if (grid[p]! <= boundary) continue;
        const s = srcIdx[p]!;
        if (s < 0) continue;
        const sx = s % image.width;
        const sy = (s - sx) / image.width;
        const u = (sx + 0.5) / image.width;
        const v = (sy + 0.5) / image.height;
        if (u >= region.x && u < region.x + region.w && v >= region.y && v < region.y + region.h) {
          out[p] = grid[p]!;
          regionTotal += 1;
        }
      }
      return { grid: out, totalPx: regionTotal };
    };
    for (const keyRegion of entity.keyRegions ?? []) {
      const rg = regionGrid(keyRegion.rect);
      layer.keyGrids.push({ name: keyRegion.name, grid: rg.grid, totalPx: rg.totalPx });
    }
    if (entity.bodyRegion) {
      layer.bodyGrid = regionGrid(entity.bodyRegion).grid;
    } else {
      layer.bodyGrid = grid;
    }
    if (totalPx === 0 && layer.reason === null) layer.reason = 'outside-board';
  }

  const measurableLayers = layers.filter(isMeasurableLayer);
  for (const layer of measurableLayers) {
    const grid = layer.grid!;
    const fronts = measurableLayers.filter((o) => o !== layer && o.z! > layer.z!);
    let visible = 0;
    const keyVisible = layer.keyGrids.map(() => 0);
    for (let p = 0; p < N; p += 1) {
      if (grid[p]! <= boundary) continue;
      let covered = false;
      for (const front of fronts) {
        if (front.grid![p]! >= occlusion) {
          covered = true;
          break;
        }
      }
      if (!covered) visible += 1;
      for (let r = 0; r < layer.keyGrids.length; r += 1) {
        if (!covered && layer.keyGrids[r]!.grid[p]! > boundary) keyVisible[r] = keyVisible[r]! + 1;
      }
    }
    layer.visiblePx = visible;
    layer.visibility = visible / layer.totalPx;
    layer.keyVisibility = {};
    layer.keyGrids.forEach((kr, idx) => {
      layer.keyVisibility[kr.name] = kr.totalPx > 0 ? keyVisible[idx]! / kr.totalPx : null;
    });
  }

  const items: Record<string, ItemMeasurement> = {};
  for (const layer of layers) {
    const measurable = isMeasurableLayer(layer);
    items[layer.entity.id] = {
      id: layer.entity.id,
      role: layer.entity.role,
      group: layer.entity.group,
      measurable,
      unreadableReason: measurable ? null : layer.reason,
      visibility: measurable && layer.visibility !== null ? layer.visibility : null,
      keyVisibility: measurable ? layer.keyVisibility : {},
      visiblePx: measurable ? layer.visiblePx : 0,
      totalPx: layer.totalPx,
      clippedPx: layer.clippedPx,
      actualPrincipalLength: layer.actualPrincipalLength,
      principalRatio: layer.principalRatio,
      frozenNatural: layer.frozen ?? null,
      z: layer.z,
      bbox: layer.bbox,
    };
  }

  const layerById = new Map<string, WorkingLayer>();
  for (const layer of layers) layerById.set(layer.entity.id, layer);
  const expectedIds = scene.expectedIds ? [...scene.expectedIds] : Array.from(new Set(scene.entities.map((e) => e.id)));
  const expectedSet = new Set(expectedIds);
  const presentCount = expectedIds.filter(
    (id) => entityById.has(id) && hasOwn(scene.placements, id) && scene.placements[id] != null,
  ).length;
  const measurableCount = expectedIds.filter((id) => items[id]?.measurable === true).length;
  const complete = expectedIds.every((id) => items[id]?.measurable === true);

  const worstFor = (category: 'main' | 'bag' | 'accessory'): number | null => {
    const list = scene.entities.filter((e) => expectedSet.has(e.id) && roleCategory(e.role) === category);
    if (!list.length) return null;
    let worst = 1;
    for (const entity of list) {
      const m = items[entity.id];
      if (!m || !m.measurable || m.visibility === null) return null;
      if (m.visibility < worst) worst = m.visibility;
    }
    return worst;
  };

  const scaleRatios: Record<string, number> = {};
  for (const layer of layers) {
    if (!expectedSet.has(layer.entity.id)) continue;
    if (layer.principalRatio !== null && Number.isFinite(layer.principalRatio)) {
      scaleRatios[layer.entity.id] = layer.principalRatio;
    }
  }
  const ratioValues = Object.values(scaleRatios);
  const sceneScale = ratioValues.length ? median(ratioValues) : null;
  const scaleSpread = ratioValues.length > 1 ? Math.max(...ratioValues) - Math.min(...ratioValues) : 0;

  const activeLayers = measurableLayers.filter((l) => expectedSet.has(l.entity.id));
  const composition = computeComposition(layers, activeLayers, board, opts);
  const metrics: SceneMetrics = {
    items,
    memberCount: expectedIds.length,
    presentCount,
    measurableCount,
    complete,
    worstMain: worstFor('main'),
    worstBag: worstFor('bag'),
    worstAccessory: worstFor('accessory'),
    sceneScale,
    scaleSpread,
    scaleRatios,
    links: composition.links,
    sameGroupOverlaps: composition.sameGroupOverlaps,
    effectiveOverlapPairs: composition.effectiveOverlapPairs,
    maxInternalEmptyRowPx: composition.maxInternalEmptyRowPx,
    maxInternalEmptyColPx: composition.maxInternalEmptyColPx,
  };
  return { board, opts, expectedIds, entityById, layers, layerById, metrics };
}

export function measureScene(scene: OracleScene): SceneMetrics {
  return computeScene(scene).metrics;
}

function violation(
  code: string,
  message: string,
  entityId?: string,
  data?: Record<string, unknown>,
): OracleViolation {
  const prefix = code.slice(0, 2);
  const check: OracleViolation['check'] =
    prefix === 'H1' || prefix === 'H2' || prefix === 'H3' || prefix === 'H4' || prefix === 'H5' || prefix === 'H6'
      ? prefix
      : 'H1';
  return {
    code,
    check,
    message,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(data !== undefined ? { data } : {}),
  };
}

function anchorPoint(
  layer: WorkingLayer | undefined,
  anchor?: { x: number; y: number },
): { x: number; y: number } | null {
  if (!layer || !layer.validPlacement || !layer.imageValid || !layer.image || !layer.placement || layer.k === null) {
    return null;
  }
  const nx = anchor?.x ?? 0.5;
  const ny = anchor?.y ?? 0.5;
  const rad = (layer.placement.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = layer.placement.x + layer.placement.w / 2;
  const cy = layer.placement.y + layer.placement.h / 2;
  const lx = (nx - 0.5) * layer.image.width * layer.k;
  const ly = (ny - 0.5) * layer.image.height * layer.k;
  return { x: cx + cos * lx - sin * ly, y: cy + sin * lx + cos * ly };
}

export function evaluateOracleScene(scene: OracleScene): OracleEvaluation {
  const state = computeScene(scene);
  const { board, opts, expectedIds, entityById, layers, layerById, metrics } = state;
  const expectedSet = new Set(expectedIds);
  const reported = scene.reported;
  const violations: OracleViolation[] = [];

  // ---- H1: integrity, conservation, readability, incomplete data ----
  const seenEntityIds = new Set<string>();
  for (const entity of scene.entities) {
    if (seenEntityIds.has(entity.id)) {
      violations.push(violation('H1.duplicate-member', `duplicate entity ${entity.id}`, entity.id));
    }
    seenEntityIds.add(entity.id);
  }
  const seenExpected = new Set<string>();
  for (const id of expectedIds) {
    if (seenExpected.has(id)) violations.push(violation('H1.duplicate-member', `duplicate expected id ${id}`, id));
    seenExpected.add(id);
  }
  const presentIds = new Set<string>([...scene.entities.map((e) => e.id), ...Object.keys(scene.placements)]);
  for (const id of presentIds) {
    if (!expectedSet.has(id)) violations.push(violation('H1.extra-member', `unexpected member ${id}`, id));
  }
  for (const id of expectedIds) {
    const entity = entityById.get(id);
    if (!entity) {
      violations.push(violation('H1.missing-member', `expected member ${id} is absent`, id, { reason: 'entity' }));
      continue;
    }
    const hasPlacement = hasOwn(scene.placements, id) && scene.placements[id] != null;
    if (!hasPlacement) {
      violations.push(violation('H1.missing-member', `expected member ${id} has no placement`, id, { reason: 'placement' }));
    }
    const layer = layerById.get(id);
    if (!layer) continue;
    if (layer.imageIssue) {
      violations.push(
        violation('H1.unreadable-member', `member ${id} has unreadable pixels (${layer.imageIssue})`, id, {
          reason: layer.imageIssue,
        }),
      );
    }
    if (hasPlacement && layer.placementIssue === 'invalid-placement') {
      violations.push(violation('H1.invalid-placement', `member ${id} has an invalid placement`, id));
    }
  }
  if (reported?.memberCount !== undefined && reported.memberCount !== expectedIds.length) {
    violations.push(
      violation(
        'H1.member-count-mismatch',
        `reported memberCount ${reported.memberCount} != expected ${expectedIds.length}`,
        undefined,
        { reported: reported.memberCount, expected: expectedIds.length },
      ),
    );
  }
  if (reported?.measurableCount !== undefined && reported.measurableCount !== metrics.measurableCount) {
    violations.push(
      violation(
        'H1.measurable-count-mismatch',
        `reported measurableCount ${reported.measurableCount} != measured ${metrics.measurableCount}`,
        undefined,
        { reported: reported.measurableCount, measured: metrics.measurableCount },
      ),
    );
  }
  const unreadableExpected = expectedIds.filter((id) => {
    const m = metrics.items[id];
    return Boolean(m) && !m.measurable;
  });
  if (unreadableExpected.length > 0) {
    if (reported?.incomplete === false) {
      violations.push(
        violation('H1.incomplete-claimed-complete', 'scene claims completeness with unmeasurable members', undefined, {
          unreadable: unreadableExpected,
        }),
      );
    }
    if (reported?.overallOk === true) {
      violations.push(
        violation('H1.unmeasurable-claimed-pass', 'scene claims pass with unmeasurable members', undefined, {
          unreadable: unreadableExpected,
        }),
      );
    }
    if (reported?.missing !== undefined) {
      const listed = new Set(reported.missing);
      const omitted = unreadableExpected.filter((id) => !listed.has(id));
      if (omitted.length) {
        violations.push(
          violation('H1.missing-list-incomplete', 'reported missing list omits unmeasurable members', undefined, {
            omitted,
          }),
        );
      }
    }
  }

  // ---- H2: complete alpha silhouette inside rounded board ----
  for (const layer of layers) {
    if (!expectedSet.has(layer.entity.id) || !layer.readable || !layer.validPlacement) continue;
    if (layer.clippedPx > 0) {
      const hiddenExcuse = Boolean(layer.placement?.overflowHidden || layer.placement?.clipPath);
      violations.push(
        violation('H2.out-of-bounds', `member ${layer.entity.id} has ${layer.clippedPx} alpha>8 pixels outside the rounded board`, layer.entity.id, {
          clippedPx: layer.clippedPx,
          overflowHidden: hiddenExcuse,
        }),
      );
      if (hiddenExcuse) {
        violations.push(
          violation('H2.overflow-hidden-excuse', `member ${layer.entity.id} relies on overflow/clip hiding to mask out-of-bounds alpha`, layer.entity.id, {
            clippedPx: layer.clippedPx,
          }),
        );
      }
    }
  }

  // ---- H3: frozen natural scale, single s, declared natural, layer order ----
  const declared = reported?.declaredNatural;
  for (const entity of scene.entities) {
    if (!expectedSet.has(entity.id)) continue;
    const layer = layerById.get(entity.id);
    const frozen = layer?.frozen ?? entity.natural;
    const validFrozen =
      Boolean(frozen) &&
      (frozen.principalAxis === 'width' || frozen.principalAxis === 'height') &&
      Number.isFinite(frozen.principalLength) &&
      frozen.principalLength > 0;
    if (!validFrozen) {
      violations.push(violation('H3.frozen-natural-invalid', `member ${entity.id} has invalid frozen natural geometry`, entity.id));
      continue;
    }
    if (scene.frozenCatalog?.[entity.id] && !sameNatural(entity.natural, scene.frozenCatalog[entity.id]!)) {
      violations.push(
        violation('H3.frozen-natural-altered', `member ${entity.id} changed frozen natural geometry vs catalog`, entity.id, {
          source: 'entity-natural',
          expected: scene.frozenCatalog[entity.id],
          actual: entity.natural,
        }),
      );
    }
    if (declared && declared[entity.id] && !sameNatural(declared[entity.id]!, frozen)) {
      violations.push(
        violation('H3.frozen-natural-altered', `member ${entity.id} reported altered natural R`, entity.id, {
          source: 'declared',
          expected: frozen,
          actual: declared[entity.id],
        }),
      );
    }
  }
  const ratioValues = Object.values(metrics.scaleRatios);
  if (ratioValues.length > 1) {
    const min = Math.min(...ratioValues);
    const max = Math.max(...ratioValues);
    const tol = opts.scaleTolerance * Math.max(1, Math.abs(min), Math.abs(max));
    if (max - min > tol + 1e-12) {
      violations.push(
        violation('H3.scale-spread', `per-item recovered L/R spread ${min.toFixed(4)}..${max.toFixed(4)}; all roles must share one s`, undefined, {
          min,
          max,
          ratios: { ...metrics.scaleRatios },
        }),
      );
    }
  }
  if (reported?.sceneScale !== undefined && reported.sceneScale !== null) {
    if (!Number.isFinite(reported.sceneScale) || metrics.sceneScale === null) {
      violations.push(
        violation('H3.scene-scale-mismatch', 'reported sceneScale cannot be verified', undefined, {
          reported: reported.sceneScale,
          measured: metrics.sceneScale,
        }),
      );
    } else if (
      Math.abs(reported.sceneScale - metrics.sceneScale) >
      opts.scaleTolerance * Math.max(1, Math.abs(metrics.sceneScale)) + 1e-12
    ) {
      violations.push(
        violation('H3.scene-scale-mismatch', 'reported sceneScale differs from recovered s', undefined, {
          reported: reported.sceneScale,
          measured: metrics.sceneScale,
        }),
      );
    }
  }

  const placedEntities: OracleEntity[] = [];
  const placedIds = new Set<string>();
  for (const entity of scene.entities) {
    if (!expectedSet.has(entity.id) || placedIds.has(entity.id)) continue;
    const p = scene.placements[entity.id];
    if (!isValidPlacement(p)) continue;
    placedIds.add(entity.id);
    placedEntities.push(entity);
  }
  for (let i = 0; i < placedEntities.length; i += 1) {
    for (let j = i + 1; j < placedEntities.length; j += 1) {
      const a = placedEntities[i]!;
      const b = placedEntities[j]!;
      const zA = scene.placements[a.id]!.z;
      const zB = scene.placements[b.id]!.z;
      if (a.layer && b.layer && a.layer.region === b.layer.region) {
        if (a.layer.order !== b.layer.order) {
          const ok = a.layer.order < b.layer.order ? zA < zB : zB < zA;
          if (!ok) {
            violations.push(
              violation('H3.explicit-layer-order', `same-region explicit layer order violated by ${a.id}/${b.id}`, a.id, {
                region: a.layer.region,
                a: a.id,
                b: b.id,
                orderA: a.layer.order,
                orderB: b.layer.order,
                zA,
                zB,
              }),
            );
          }
        }
        continue;
      }
      let required: 'a-behind-b' | 'b-behind-a' | null = null;
      if (a.role === 'outer' && b.role === 'top') required = 'a-behind-b';
      else if (b.role === 'outer' && a.role === 'top') required = 'b-behind-a';
      else if (a.group === 'lower' && b.group === 'lower') {
        if (a.baseLayer && !b.baseLayer) required = 'a-behind-b';
        else if (!a.baseLayer && b.baseLayer) required = 'b-behind-a';
      }
      if (required === 'a-behind-b' && !(zA < zB)) {
        violations.push(
          violation('H3.default-layer-order', `outer/base ${a.id} must sit behind ${b.id}`, a.id, {
            behind: a.id,
            front: b.id,
            zBehind: zA,
            zFront: zB,
          }),
        );
      } else if (required === 'b-behind-a' && !(zB < zA)) {
        violations.push(
          violation('H3.default-layer-order', `outer/base ${b.id} must sit behind ${a.id}`, b.id, {
            behind: b.id,
            front: a.id,
            zBehind: zB,
            zFront: zA,
          }),
        );
      }
    }
  }
  const zGroups = new Map<number, string[]>();
  for (const entity of placedEntities) {
    const z = scene.placements[entity.id]!.z;
    const ids = zGroups.get(z) ?? [];
    ids.push(entity.id);
    zGroups.set(z, ids);
  }
  for (const [z, ids] of zGroups) {
    if (ids.length > 1) {
      violations.push(violation('H3.duplicate-z', `multiple members share z=${z}`, undefined, { z, ids }));
    }
  }

  // ---- H4: cumulative front-layer visibility & reported stats ----
  for (const id of expectedIds) {
    const m = metrics.items[id];
    if (!m) continue;
    if (m.measurable && m.visibility !== null) {
      const category = roleCategory(m.role);
      if (category === 'main' && m.visibility < opts.minMainVisibility - 1e-9) {
        violations.push(
          violation('H4.main-visibility', `main member ${id} visibility ${(m.visibility * 100).toFixed(2)}% < ${(opts.minMainVisibility * 100).toFixed(0)}%`, id, {
            visibility: m.visibility,
            threshold: opts.minMainVisibility,
          }),
        );
      } else if (category === 'bag' && m.visibility < opts.minBagVisibility - 1e-9) {
        violations.push(
          violation('H4.bag-visibility', `bag ${id} visibility ${(m.visibility * 100).toFixed(2)}% < ${(opts.minBagVisibility * 100).toFixed(0)}%`, id, {
            visibility: m.visibility,
            threshold: opts.minBagVisibility,
          }),
        );
      } else if (category === 'accessory' && m.visibility < opts.minAccessoryVisibility - 1e-9) {
        violations.push(
          violation('H4.accessory-visibility', `accessory ${id} visibility ${(m.visibility * 100).toFixed(2)}% < ${(opts.minAccessoryVisibility * 100).toFixed(0)}%`, id, {
            visibility: m.visibility,
            threshold: opts.minAccessoryVisibility,
          }),
        );
      }
    } else if (m.unreadableReason === 'outside-board') {
      violations.push(violation('H4.visibility-unmeasurable', `member ${id} has no on-board foreground pixels`, id));
    }
  }
  if (reported?.visibility) {
    for (const [id, claimed] of Object.entries(reported.visibility)) {
      if (claimed === null || claimed === undefined) continue;
      const m = metrics.items[id];
      if (!m || !m.measurable || m.visibility === null) {
        violations.push(
          violation('H1.unmeasurable-claimed-visible', `member ${id} is unmeasurable but reports visibility ${String(claimed)}`, id, {
            claimed,
          }),
        );
        continue;
      }
      if (!Number.isFinite(claimed) || Math.abs(claimed - m.visibility) > opts.reportedVisibilityTolerance + 1e-12) {
        violations.push(
          violation('H4.reported-visibility-mismatch', `member ${id} claims visibility ${String(claimed)} but oracle measured ${m.visibility.toFixed(6)}`, id, {
            claimed,
            measured: m.visibility,
          }),
        );
      }
    }
  }
  const compareWorst = (field: 'minMain' | 'minBag' | 'worstAccessory', measured: number | null) => {
    const claimed = reported?.[field];
    if (claimed === undefined || claimed === null) return;
    if (!Number.isFinite(claimed)) {
      violations.push(violation('H4.reported-worst-mismatch', `${field} claim is not finite`, undefined, { field, claimed, measured }));
      return;
    }
    if (measured === null) {
      violations.push(
        violation('H1.unmeasurable-claimed-visible', `${field}=${claimed} claimed while worst member is unmeasurable`, undefined, {
          field,
          claimed,
        }),
      );
      violations.push(
        violation('H4.reported-worst-mismatch', `${field} cannot be computed as ${claimed} with unmeasurable members`, undefined, {
          field,
          claimed,
          measured: null,
          reason: 'incomplete',
        }),
      );
      return;
    }
    if (Math.abs(claimed - measured) > opts.reportedVisibilityTolerance + 1e-12) {
      violations.push(violation('H4.reported-worst-mismatch', `${field} claims ${claimed} but oracle measured ${measured}`, undefined, {
        field,
        claimed,
        measured,
      }));
    }
  };
  compareWorst('minMain', metrics.worstMain);
  compareWorst('minBag', metrics.worstBag);
  compareWorst('worstAccessory', metrics.worstAccessory);

  // ---- H5: same-group light overlap, cross-group compactness, no grid/empty bands ----
  const uniqueExpected = [...new Map(scene.entities.filter((e) => expectedSet.has(e.id)).map((e) => [e.id, e])).values()];
  for (const groupName of ['upper', 'lower'] as const) {
    const members = uniqueExpected.filter((e) => e.group === groupName && metrics.items[e.id]?.measurable === true);
    if (members.length < 2) continue;
    const band = groupName === 'upper' ? opts.upperOverlapBand : opts.lowerOverlapBand;
    for (const member of members) {
      const ratios = metrics.sameGroupOverlaps
        .filter((o) => o.group === groupName && (o.a === member.id || o.b === member.id))
        .map((o) => o.ratio);
      const maxRatio = ratios.length ? Math.max(...ratios) : 0;
      if (maxRatio < band[0] - 1e-9) {
        violations.push(
          violation('H5.same-group-overlap', `${groupName} member ${member.id} effective overlap ${(maxRatio * 100).toFixed(2)}% below band`, member.id, {
            group: groupName,
            maxRatio,
            band,
            reason: 'too-sparse',
          }),
        );
      } else if (maxRatio > band[1] + 1e-9) {
        violations.push(
          violation('H5.same-group-overlap', `${groupName} member ${member.id} effective overlap ${(maxRatio * 100).toFixed(2)}% above band`, member.id, {
            group: groupName,
            maxRatio,
            band,
            reason: 'too-heavy',
          }),
        );
      }
    }
  }
  for (const link of metrics.links) {
    if (link.status === 'fail') {
      violations.push(
        violation('H5.cross-gap', `${link.link} silhouette gap ${link.gapFrac !== null ? (link.gapFrac * 100).toFixed(2) : 'inf'}% of board width exceeds 5%`, undefined, {
          link: link.link,
          gapPx: link.gapPx,
          gapFrac: link.gapFrac,
          bagBodyOnly: link.bagBodyOnly,
        }),
      );
    } else if (link.status === 'unsupported') {
      violations.push(
        violation('H5.unsupported-contact', `${link.link} contact has support ${link.supportPx}px < ${opts.minContactSupportPx}px`, undefined, {
          link: link.link,
          gapPx: link.gapPx,
          supportPx: link.supportPx,
          minContactSupportPx: opts.minContactSupportPx,
          bagBodyOnly: link.bagBodyOnly,
        }),
      );
    } else if (link.status === 'occluded') {
      violations.push(
        violation('H5.occluded-contact', `${link.link} intersection is fully covered by a third front layer`, undefined, {
          link: link.link,
          bagBodyOnly: link.bagBodyOnly,
        }),
      );
    } else if (link.status === 'missing') {
      violations.push(
        violation('H5.cross-gap', `${link.link} has no effective visible contact`, undefined, {
          link: link.link,
          gapPx: link.gapPx,
          gapFrac: link.gapFrac,
          reason: 'no-effective-contact',
          bagBodyOnly: link.bagBodyOnly,
        }),
      );
    }
  }
  for (const entity of uniqueExpected) {
    if (!entity.edgeHugging) continue;
    const m = metrics.items[entity.id];
    if (!m || !m.measurable || !m.bbox) continue;
    const distancePx = Math.min(m.bbox.minX, board.width - 1 - m.bbox.maxX, m.bbox.minY, board.height - 1 - m.bbox.maxY);
    const limitPx = opts.edgeHugMaxFrac * board.width;
    if (distancePx > limitPx + 1e-9) {
      violations.push(
        violation('H5.edge-hugging', `small bag ${entity.id} is ${distancePx}px from the nearest edge (max ${limitPx}px)`, entity.id, {
          distancePx,
          limitPx,
        }),
      );
    }
  }
  if (metrics.measurableCount >= 4 && metrics.effectiveOverlapPairs === 0) {
    violations.push(
      violation('H5.grid-layout', 'no effective silhouette overlap among members; layout is a detached grid', undefined, {
        measurableCount: metrics.measurableCount,
      }),
    );
  }
  const rowLimitPx = opts.maxInternalEmptyBandFrac * board.height;
  const colLimitPx = opts.maxInternalEmptyBandFrac * board.width;
  if (metrics.maxInternalEmptyRowPx > rowLimitPx + 1e-9) {
    violations.push(
      violation('H5.internal-empty-band', `internal empty horizontal band ${metrics.maxInternalEmptyRowPx}px > ${rowLimitPx}px`, undefined, {
        orientation: 'horizontal',
        px: metrics.maxInternalEmptyRowPx,
        limitPx: rowLimitPx,
      }),
    );
  }
  if (metrics.maxInternalEmptyColPx > colLimitPx + 1e-9) {
    violations.push(
      violation('H5.internal-empty-band', `internal empty vertical band ${metrics.maxInternalEmptyColPx}px > ${colLimitPx}px`, undefined, {
        orientation: 'vertical',
        px: metrics.maxInternalEmptyColPx,
        limitPx: colLimitPx,
      }),
    );
  }

  // ---- H6: key regions, anchors, reported pass ----
  for (const id of expectedIds) {
    const m = metrics.items[id];
    if (!m || !m.measurable) continue;
    const threshold = roleCategory(m.role) === 'accessory' ? opts.minKeyVisibilityAccessory : opts.minKeyVisibility;
    for (const [regionName, ratio] of Object.entries(m.keyVisibility)) {
      if (ratio === null) continue;
      if (ratio < threshold - 1e-9) {
        violations.push(
          violation('H6.key-region-occluded', `member ${id} key region "${regionName}" visible ${(ratio * 100).toFixed(1)}% < ${(threshold * 100).toFixed(0)}%`, id, {
            region: regionName,
            visibility: ratio,
            threshold,
          }),
        );
      }
    }
  }
  for (const entity of uniqueExpected) {
    const req = entity.anchorRequirement;
    if (!req) continue;
    const subjectLayer = layerById.get(entity.id);
    const refEntity = entityById.get(req.referenceId);
    const refLayer = refEntity ? layerById.get(refEntity.id) : undefined;
    if (!refEntity || !refLayer) {
      violations.push(
        violation('H6.anchor-reference-missing', `anchor reference ${req.referenceId} is absent`, entity.id, {
          referenceId: req.referenceId,
        }),
      );
      continue;
    }
    const subjectPoint = anchorPoint(subjectLayer, entity.anchor);
    const referencePoint = anchorPoint(refLayer, refEntity.anchor);
    if (!subjectPoint || !referencePoint) continue;
    const margin = req.marginPx ?? 0;
    let ok = false;
    if (req.relation === 'below') ok = subjectPoint.y >= referencePoint.y + margin - 1e-9;
    else if (req.relation === 'above') ok = subjectPoint.y <= referencePoint.y - margin + 1e-9;
    else if (req.relation === 'left-of') ok = subjectPoint.x <= referencePoint.x - margin + 1e-9;
    else ok = subjectPoint.x >= referencePoint.x + margin - 1e-9;
    if (!ok) {
      violations.push(
        violation('H6.anchor-relation', `${entity.id} anchor must be ${req.relation} ${req.referenceId} anchor`, entity.id, {
          referenceId: req.referenceId,
          relation: req.relation,
          subject: [subjectPoint.x, subjectPoint.y],
          reference: [referencePoint.x, referencePoint.y],
        }),
      );
    }
  }
  if (reported?.overallOk === true && violations.length > 0) {
    violations.push(
      violation('H1.false-pass', 'candidate reports overallOk while oracle found violations', undefined, {
        violations: violations.length,
      }),
    );
  }
  return { sceneId: scene.id, ok: violations.length === 0, violations, metrics };
}

export function evaluateOracleScenes(scenes: readonly OracleScene[]): OracleSetEvaluation {
  const sceneEvals = scenes.map((scene) => evaluateOracleScene(scene));
  const crossSceneViolations: OracleViolation[] = [];
  const groups = new Map<string, number[]>();
  scenes.forEach((scene, index) => {
    if (scene.outfitId === undefined) return;
    const list = groups.get(scene.outfitId) ?? [];
    list.push(index);
    groups.set(scene.outfitId, list);
  });
  // A fixture key denotes one variant and one set of evidence. Natural size
  // follows that key across outfits; scale is shared only within one outfit.
  const frozen = new Map<string, { natural: FrozenNatural; sceneId: string }>();
  for (const scene of scenes) {
    for (const entity of scene.entities) {
      const key = JSON.stringify([entity.id, entity.image?.key]);
      const prev = frozen.get(key);
      if (!prev) frozen.set(key, { natural: entity.natural, sceneId: scene.id });
      else if (!sameNatural(prev.natural, entity.natural)) {
        crossSceneViolations.push(violation('H3.frozen-natural-changed',
          `member ${entity.id} changed natural size across outfits or boards`, entity.id, {
            outfitId: scene.outfitId, baselineSceneId: prev.sceneId, sceneId: scene.id,
            baseline: prev.natural, changed: entity.natural,
          }));
      }
    }
  }
  for (const [outfitId, indices] of groups) {
    if (indices.length < 2) continue;
    const scales: Array<{ sceneId: string; scale: number }> = [];
    for (const index of indices) {
      const metrics = sceneEvals[index]!.metrics;
      if (metrics.sceneScale !== null) scales.push({ sceneId: scenes[index]!.id, scale: metrics.sceneScale });
    }
    if (scales.length >= 2) {
      const base = scales[0]!;
      const tol = resolveOptions(scenes[indices[0]!]!.options).scaleTolerance;
      for (let i = 1; i < scales.length; i += 1) {
        const current = scales[i]!;
        if (Math.abs(current.scale - base.scale) > tol * Math.max(1, Math.abs(base.scale), Math.abs(current.scale)) + 1e-12) {
          crossSceneViolations.push(
            violation(
              'H3.continuation-scale',
              `outfit ${outfitId} scenes do not share one sceneScale`,
              undefined,
              { outfitId, baseline: base, changed: current, scales },
            ),
          );
        }
      }
    }
  }
  const sceneViolations = sceneEvals.flatMap((e) => e.violations);
  const all = [...sceneViolations, ...crossSceneViolations];
  return {
    ok: all.length === 0,
    scenes: sceneEvals,
    violations: all,
    crossSceneViolations,
  };
}

// ---------------------------------------------------------------------------
// X09 simulated DOM / known-point audit (not a browser test).
// ---------------------------------------------------------------------------

export function domMatrixFor(
  placement: Pick<OraclePlacement, 'x' | 'y' | 'w' | 'h' | 'rot'>,
  boxWidth: number,
  boxHeight: number,
): DomMatrix {
  const rad = (placement.rot * Math.PI) / 180;
  const a = Math.cos(rad);
  const b = Math.sin(rad);
  const c = -b;
  const d = a;
  const cx = placement.x + placement.w / 2;
  const cy = placement.y + placement.h / 2;
  const e = cx - (a * boxWidth / 2 + c * boxHeight / 2);
  const f = cy - (b * boxWidth / 2 + d * boxHeight / 2);
  return [a, b, c, d, e, f];
}

export function applyDomMatrix(matrix: DomMatrix, localX: number, localY: number): { x: number; y: number } {
  return {
    x: matrix[0] * localX + matrix[2] * localY + matrix[4],
    y: matrix[1] * localX + matrix[3] * localY + matrix[5],
  };
}

function invertDomPoint(matrix: DomMatrix, x: number, y: number): { x: number; y: number } | null {
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2];
  if (Math.abs(det) < 1e-12) return null;
  const dx = x - matrix[4];
  const dy = y - matrix[5];
  return {
    x: (matrix[3] * dx - matrix[2] * dy) / det,
    y: (-matrix[1] * dx + matrix[0] * dy) / det,
  };
}

export function makeDomLayer(
  entity: OracleEntity,
  placement: OraclePlacement,
  opts: { accountId?: string; imageKey?: string; hasImage?: boolean } = {},
): DomMockLayer {
  const image = entity.image;
  const accountId = opts.accountId ?? 'acct-a';
  if (isValidAlphaImage(image) && isValidPlacement(placement)) {
    const k = Math.min(placement.w / image.width, placement.h / image.height);
    const boxWidth = image.width * k;
    const boxHeight = image.height * k;
    return {
      id: entity.id,
      placement: { ...placement },
      image,
      dom: {
        boxWidth,
        boxHeight,
        naturalWidth: image.width,
        naturalHeight: image.height,
        matrix: domMatrixFor(placement, boxWidth, boxHeight),
        zIndex: placement.z,
        overflowHidden: placement.overflowHidden,
      },
      state: {
        accountId,
        imageKey: opts.imageKey ?? image.key,
        hasImage: opts.hasImage ?? true,
      },
    };
  }
  return {
    id: entity.id,
    placement: { ...placement },
    image: image ?? null,
    dom: {
      boxWidth: 0,
      boxHeight: 0,
      naturalWidth: 0,
      naturalHeight: 0,
      matrix: [0, 0, 0, 0, 0, 0],
      zIndex: placement.z,
      overflowHidden: placement.overflowHidden,
    },
    state: {
      accountId,
      imageKey: opts.imageKey ?? image?.key ?? null,
      hasImage: opts.hasImage ?? false,
    },
  };
}

function oracleDomHit(
  layers: readonly DomMockLayer[],
  pointer: { x: number; y: number },
  opts: OracleOptions,
): string | null {
  const sorted = layers
    .map((layer, index) => ({ layer, index }))
    .sort((a, b) => b.layer.dom.zIndex - a.layer.dom.zIndex || b.index - a.index);
  for (const { layer } of sorted) {
    if (!layer.state.hasImage) continue;
    const image = layer.image;
    if (!isValidAlphaImage(image)) continue;
    const { dom } = layer;
    if (!(dom.boxWidth > 0) || !(dom.boxHeight > 0)) continue;
    const inv = invertDomPoint(dom.matrix, pointer.x, pointer.y);
    if (!inv) continue;
    const u = inv.x / dom.boxWidth;
    const v = inv.y / dom.boxHeight;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
    const sx = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
    const sy = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
    if ((image.alpha[sy * image.width + sx] ?? 0) > opts.alphaBoundary) return layer.id;
  }
  return null;
}

export function auditDomContract(sample: DomAuditSample): OracleViolation[] {
  const opts = resolveOptions(sample.options);
  const violations: OracleViolation[] = [];
  for (const layer of sample.layers) {
    const { dom, state } = layer;
    if (state.accountId !== sample.account.id) {
      violations.push(
        violation('H6.account-stale-image', `layer ${layer.id} still belongs to account ${state.accountId}`, layer.id, {
          reason: 'account-id',
          stateAccount: state.accountId,
          currentAccount: sample.account.id,
        }),
      );
    }
    if (state.imageKey !== null && !sample.account.allowedImageKeys.includes(state.imageKey)) {
      violations.push(
        violation('H6.account-stale-image', `layer ${layer.id} uses asset ${state.imageKey} not owned by current account`, layer.id, {
          reason: 'not-owned',
          imageKey: state.imageKey,
        }),
      );
    }
    const image = layer.image;
    if (isValidAlphaImage(image)) {
      if (!state.hasImage) {
        violations.push(violation('H6.missing-image-state', `layer ${layer.id} has image but state.hasImage=false`, layer.id));
      }
      if (state.imageKey !== image.key) {
        violations.push(
          violation('H6.stale-image-key', `layer ${layer.id} state key ${String(state.imageKey)} != current ${image.key}`, layer.id, {
            stateKey: state.imageKey,
            currentKey: image.key,
          }),
        );
      }
      if (dom.naturalWidth !== image.width || dom.naturalHeight !== image.height) {
        violations.push(
          violation('H6.dom-stale-frame', `layer ${layer.id} DOM frame still sized from old natural dimensions`, layer.id, {
            domNatural: [dom.naturalWidth, dom.naturalHeight],
            currentImage: [image.width, image.height],
          }),
        );
      }
      if (isValidPlacement(layer.placement)) {
        const k = Math.min(layer.placement.w / image.width, layer.placement.h / image.height);
        const expectedW = image.width * k;
        const expectedH = image.height * k;
        if (Math.abs(dom.boxWidth - expectedW) > 1e-6 || Math.abs(dom.boxHeight - expectedH) > 1e-6) {
          violations.push(
            violation('H6.dom-box-mismatch', `layer ${layer.id} DOM box does not match contain-fit box`, layer.id, {
              box: [dom.boxWidth, dom.boxHeight],
              expected: [expectedW, expectedH],
            }),
          );
        }
        const rad = (layer.placement.rot * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const cx = layer.placement.x + layer.placement.w / 2;
        const cy = layer.placement.y + layer.placement.h / 2;
        const samples: Array<[number, number]> = [
          [0.5, 0.5],
          [0.05, 0.05],
          [0.95, 0.05],
          [0.05, 0.95],
          [0.95, 0.95],
          [0.25, 0.75],
        ];
        let maxError = 0;
        let worstSample: { u: number; v: number; expected: [number, number]; actual: [number, number] } | null = null;
        for (const [u, v] of samples) {
          const ldx = (u - 0.5) * image.width * k;
          const ldy = (v - 0.5) * image.height * k;
          const ex = cx + cos * ldx - sin * ldy;
          const ey = cy + sin * ldx + cos * ldy;
          const domPt = applyDomMatrix(dom.matrix, u * dom.boxWidth, v * dom.boxHeight);
          const error = Math.hypot(ex - domPt.x, ey - domPt.y);
          if (error > maxError) {
            maxError = error;
            worstSample = { u, v, expected: [ex, ey], actual: [domPt.x, domPt.y] };
          }
        }
        if (maxError > opts.domTransformTolerancePx && worstSample) {
          violations.push(
            violation('H6.dom-transform-mismatch', `layer ${layer.id} DOM transform differs from logical contain transform by ${maxError.toFixed(3)}px`, layer.id, {
              maxErrorPx: maxError,
              sample: worstSample,
            }),
          );
        }
      }
    } else if (layer.image === null && state.hasImage) {
      violations.push(violation('H6.missing-image-state', `layer ${layer.id} claims hasImage for a missing image`, layer.id));
    }
  }
  for (let i = 0; i < sample.layers.length; i += 1) {
    for (let j = i + 1; j < sample.layers.length; j += 1) {
      const a = sample.layers[i]!;
      const b = sample.layers[j]!;
      if (a.placement.z < b.placement.z && !(a.dom.zIndex < b.dom.zIndex)) {
        violations.push(
          violation('H6.dom-z-order', `layer ${a.id} must render behind ${b.id}`, a.id, {
            zA: a.placement.z,
            zB: b.placement.z,
            domZA: a.dom.zIndex,
            domZB: b.dom.zIndex,
          }),
        );
      }
    }
  }
  const expectedHit = oracleDomHit(sample.layers, sample.pointer, opts);
  if (expectedHit !== sample.observedHitId) {
    const observed = sample.observedHitId ? sample.layers.find((l) => l.id === sample.observedHitId) : undefined;
    let reason = 'wrong-layer';
    let extraCode: string | null = null;
    if (sample.observedHitId !== null && !observed) {
      reason = 'unknown-id';
    } else if (observed) {
      if (!observed.state.hasImage || !isValidAlphaImage(observed.image)) {
        reason = 'missing-image';
        extraCode = 'H6.hit-missing-image';
      } else {
        const inv = invertDomPoint(observed.dom.matrix, sample.pointer.x, sample.pointer.y);
        if (inv && observed.dom.boxWidth > 0 && observed.dom.boxHeight > 0) {
          const u = inv.x / observed.dom.boxWidth;
          const v = inv.y / observed.dom.boxHeight;
          if (u >= 0 && u < 1 && v >= 0 && v < 1) {
            const image = observed.image;
            const sx = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
            const sy = Math.min(image.height - 1, Math.max(0, Math.floor(v * image.height)));
            if ((image.alpha[sy * image.width + sx] ?? 0) <= opts.alphaBoundary) {
              reason = 'transparent-hit';
              extraCode = 'H6.hit-transparent-hole';
            }
          }
        }
      }
    }
    violations.push(
      violation('H6.hit-mismatch', `hit at known point expected ${String(expectedHit)} but observed ${String(sample.observedHitId)}`, undefined, {
        expected: expectedHit,
        observed: sample.observedHitId,
        reason,
      }),
    );
    if (extraCode) {
      violations.push(
        violation(extraCode, `hit test selected ${String(sample.observedHitId)} (${reason})`, sample.observedHitId ?? undefined, {
          expected: expectedHit,
          observed: sample.observedHitId,
        }),
      );
    }
  }
  return violations;
}
