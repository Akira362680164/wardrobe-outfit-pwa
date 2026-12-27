/**
 * M3 joint scene solver: single unique scale, deterministic semantic topology,
 * hard-gate verified placements with coarse pre-filter and fine audit.
 *
 * Pure TypeScript, read-only input, no UI/cache/timing randomness.
 */
import type { CollagePlacement, CollageRole, LayoutBodyZone, LayoutItem } from './collageLayout';
import { bodyZoneForItem, roleForCategory } from './collageRoles';
import { resolveNatural, type NaturalItem } from './collageNatural';
import {
  SCENE_ACCESSORY_MAX_SCALE,
  SCENE_BOARD_H,
  SCENE_BOARD_W,
  SCENE_BUDGET,
  SCENE_MARGIN, SCENE_PREFERRED_INSET,
  SCENE_MIN_SCALE,
  SCENE_ORDINARY_MAX_SCALE,
  SCENE_PREFERRED_MIN,
  SCENE_SCORE_WEIGHTS,
  boardFitsAtScale,
  computeNaturalBoardFrame,
  scaleScore, occupancyScore, gapScore, aggregateUtility,
  createSceneAtom,
  evaluateBoardPlaced,
  placeBoardItems,
  type BoardEvaluation,
  type BoardMeta,
  type EvalStage,
  type NaturalBoardFrame,
  type PlacedItem,
  type SceneAtom,
  type SceneBagTier,
  type ScoreComponents,
} from './collageSceneScore';
import { buildSceneCandidates, planSceneBoards, type ComposedBoard, type SceneCandidate } from './collageTopology';

export interface SceneBoard {
  topology: string;
  placements: CollagePlacement[];
}

export interface SceneBoardAudit {
  topology: string;
  occupancy: number;
  centroid: { x: number; y: number };
  failures: string[];
  worstMain: number | null;
  worstBag: number | null;
  worstAccessory: number | null;
  score: number;
}

export interface SceneAudit {
  initialCandidates: number;
  coarseEvals: number;
  fineEvals: number;
  boards: number;
  imagedItems: number;
  scaleKind: 'ordinary' | 'accessory';
  chosenCandidate: number;
  estimatedMasks: string[];
  score: number;
  scoreComponents: ScoreComponents;
  failures: string[];
  boardAudits: SceneBoardAudit[];
}

export interface ScenePlan {
  state: 'ready' | 'degraded' | 'empty';
  scale?: number;
  boards: SceneBoard[];
  omissions: number[];
  reasons: string[];
  audit: SceneAudit;
}


function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function zeroScore(): ScoreComponents {
  return {
    groupGap: 0,
    groupOverlap: 0,
    keyRegion: 0,
    whitespace: 0,
    visualWeight: 0,
    scale: 0,
    stability: 0,
    visibilityMargin: 0,
    total: 0,
  };
}

function emptyAudit(): SceneAudit {
  return {
    initialCandidates: 0,
    coarseEvals: 0,
    fineEvals: 0,
    boards: 0,
    imagedItems: 0,
    scaleKind: 'ordinary',
    chosenCandidate: -1,
    estimatedMasks: [],
    score: 0,
    scoreComponents: zeroScore(),
    failures: [],
    boardAudits: [],
  };
}

function isSockLikeItem(item: LayoutItem): boolean {
  return item.category !== 'shoes' && (item.subcategory === 'socks' || item.subcategory === 'anklet' || item.subcategory === 'legwarmers');
}

function sceneRole(item: LayoutItem): CollageRole {
  if (item.bodyZone) {
    switch (item.bodyZone) {
      case 'upper':
        return roleForCategory(item.category ?? 'tops', item.subcategory);
      case 'one_piece':
        return 'one_piece';
      case 'lower':
        return 'bottom';
      case 'feet':
        return isSockLikeItem(item) ? 'accessory' : 'shoes';
      case 'bag':
        return 'bag';
      case 'head':
        return 'hat';
      case 'ear':
      case 'neck':
      case 'wrist':
      case 'waist':
      case 'chest':
        return 'accessory';
      case 'other':
        return 'other';
    }
  }
  return roleForCategory(item.category, item.subcategory);
}

function boxSig(box: LayoutItem['foregroundBox']): string {
  if (!box) return '-';
  return `${box.x},${box.y},${box.w},${box.h},${box.fillRatio ?? ''}`;
}

function stableSortKey(item: LayoutItem): string {
  return [
    item.id ?? '',
    item.category ?? '',
    item.subcategory ?? '',
    item.name ?? '',
    item.notes ?? '',
    item.layerRole ?? '',
    item.layerOrder ?? '',
    item.bodyZone ?? '',
    boxSig(item.foregroundBox),
    boxSig(item.bodyBox),
    item.imageWidth ?? item.width ?? '',
    item.imageHeight ?? item.height ?? '',
  ].join('\u0001');
}

function labelFor(item: LayoutItem): string {
  if (typeof item.id === 'string' && item.id.trim().length > 0) return item.id;
  const parts = [item.category ?? '', item.subcategory ?? '', item.name ?? ''].filter((p) => p.length > 0);
  return parts.length > 0 ? parts.join('/') : 'item';
}

// The evidence resolver is authoritative, including measured mini backpacks.
function bagTierFor(natural: NaturalItem): SceneBagTier {
  return natural.bagMode === 'dedicated' ? 'large'
    : natural.bagMode === 'accessory' ? 'small' : 'medium';
}

interface PendingAtom {
  item: LayoutItem;
  index: number;
  key: string;
  label: string;
  role: CollageRole;
  zone: LayoutBodyZone;
  isSockLike: boolean;
}

interface BoardRuntime {
  composed: ComposedBoard;
  frame: NaturalBoardFrame;
  scale: number;
  placed: PlacedItem[];
  meta: BoardMeta;
}

interface CandidateEval {
  pass: boolean;
  failures: string[];
  score: ScoreComponents;
  boardEvals: BoardEvaluation[];
}

interface CandidateRuntime {
  candidate: SceneCandidate;
  scale: number;
  scaleKind: 'ordinary' | 'accessory';
  boards: BoardRuntime[];
  coarse?: CandidateEval;
  fine?: CandidateEval;
}

function computeCandidateScale(
  frames: readonly NaturalBoardFrame[],
  cap: number,
): number {
  let s0 = Infinity;
  for (const f of frames) {
    const sw = f.spanW > 1e-6 ? (SCENE_BOARD_W - 2 * SCENE_MARGIN) / f.spanW : Infinity;
    const sh = f.spanH > 1e-6 ? (SCENE_BOARD_H - 2 * SCENE_MARGIN) / f.spanH : Infinity;
    // Even if all four corners fit, a heavy asymmetric scene can force
    // the centroid beyond its allowed band. Limit the *whole* scene by
    // the furthest reach from its centroid in either direction as well.
    const dx = Math.max(f.centroid[0] - f.bounds.x0, f.bounds.x1 - f.centroid[0]);
    const dy = Math.max(f.centroid[1] - f.bounds.y0, f.bounds.y1 - f.centroid[1]);
    const sx = (.57 * SCENE_BOARD_W - SCENE_MARGIN) / Math.max(dx, 1e-6);
    const sy = (.59 * SCENE_BOARD_H - SCENE_MARGIN) / Math.max(dy, 1e-6);
    s0 = Math.min(s0, sw, sh, sx, sy, cap);
  }
  if (!(s0 > 0) || !Number.isFinite(s0)) s0 = 1;
  const fitsAll = (scale: number): boolean => frames.every((f) => boardFitsAtScale(f, scale));
  if (fitsAll(s0)) return s0;
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 20; iter += 1) {
    const mid = (lo + hi) / 2;
    if (mid > 0 && fitsAll(s0 * mid)) lo = mid;
    else hi = mid;
  }
  return s0 * (lo > 0 ? lo : 0.05);
}

function minimumReadableScale(rt: CandidateRuntime): number {
  let lowerBound = SCENE_MIN_SCALE;
  for (const board of rt.boards) for (const { atom } of board.placed) {
    const minLength = atom.isBag ? 26 : atom.role === 'shoes' ? 32
      : ['outer', 'top', 'bottom', 'one_piece'].includes(atom.role) ? 54 : 0;
    const axis = atom.isBag ? Math.max(atom.bodyW, atom.bodyH) : Math.max(atom.fgW, atom.fgH);
    if (minLength) lowerBound = Math.max(lowerBound, minLength / axis);
  }
  return lowerBound;
}

// For one topology, uniform rescaling preserves visibility, key regions and
// overlap. Project area and contact lengths analytically to avoid rerunning
// pixel tests at each scale. Rebuild the chosen transforms for the final pass.
function refineScale(rt: CandidateRuntime, atoms: readonly SceneAtom[]): number {
  const hi = rt.scale;
  const lo = minimumReadableScale(rt);
  if (lo >= hi || rt.scaleKind === 'accessory') return 0;
  // A scene already inside the target density band can trade a little
  // scale for breathing room at the cuffs and soles. Sample that single
  // global scale instead of the arbitrary midpoint; never cross the
  // readable lower bound or reduce a sparse board's occupancy score.
  let insetScale = hi;
  for (const { frame } of rt.boards) {
    insetScale = Math.min(insetScale, (SCENE_BOARD_W - 2 * SCENE_PREFERRED_INSET) / Math.max(frame.spanW, 1e-6),
      (SCENE_BOARD_H - 2 * SCENE_PREFERRED_INSET) / Math.max(frame.spanH, 1e-6));
  }
  const samples = new Set([hi, Math.max(insetScale, lo), 1, .9, .8, .7, .6, lo]);
  const w = SCENE_SCORE_WEIGHTS;
  const base = rt.coarse!;
  let bestScale = hi, bestValue = -Infinity, evaluated = 0;
  for (const s of [...samples].sort((a, b) => b - a)) {
    if (s < lo || s > hi) continue;
    evaluated++;
    const ratio = s / hi;
    let total = 0;
    for (const e of base.boardEvals) {
      const area = occupancyScore(e.occupancy * ratio * ratio, e.mainCount);
      const gaps = e.links.length
        ? aggregateUtility(e.links.map(v => gapScore(v.gapPx * ratio, v.targetPx, v.rejectPx))) : 1;
      total += (area * w.whitespace + gaps * w.groupGap) * e.visibility.length;
    }
    const value = total / atoms.length + scaleScore(s, rt.scaleKind) * w.scale;
    if (value > bestValue + 1e-7 || (Math.abs(value - bestValue) <= 1e-7 && Math.abs(1 - s) < Math.abs(1 - bestScale))) { bestValue = value; bestScale = s; }
  }
  const room = insetScale >= lo && insetScale < bestScale && base.boardEvals.every(e =>
    e.mainCount >= 4 && occupancyScore(e.occupancy * (insetScale / hi) ** 2, e.mainCount) >= .9999);
  if (room) bestScale = insetScale;
  if (bestScale !== hi && rt.boards.every(b => boardFitsAtScale(b.frame, bestScale))) {
    const next = rt.boards.map(b => ({ ...b, scale: bestScale,
      placed: placeBoardItems(atoms, b.composed.ids, b.composed.positions, b.meta, b.frame, bestScale) }));
    const alternative = evaluateRuntime({ ...rt, scale: bestScale, boards: next }, 'coarse');
    evaluated++;
    if ((alternative.pass && !base.pass) ||
        (alternative.pass === base.pass && alternative.failures.length <= base.failures.length &&
          ((room && alternative.pass && alternative.score.total >= base.score.total - .5) ||
            alternative.score.total > base.score.total + 1e-7 ||
            (alternative.score.total === base.score.total && Math.abs(1 - bestScale) < Math.abs(1 - hi))))) {
      rt.scale = bestScale;
      rt.boards = next;
      rt.coarse = alternative;
    }
  }
  return evaluated;
}

function evaluateRuntime(rt: CandidateRuntime, stage: EvalStage): CandidateEval {
  const boardEvals = rt.boards.map((b) => evaluateBoardPlaced(b.placed, b.meta, {
    stage,
    scale: rt.scale,
    scaleKind: rt.scaleKind,
  }));
  const failureSet = new Set<string>();
  const lowerBound = minimumReadableScale(rt);
  if (rt.scale < lowerBound - 1e-9) failureSet.add('limited-readability');
  for (const e of boardEvals) for (const f of e.failures) failureSet.add(f);
  const failures = [...failureSet].sort(cmpText);
  const totalItems = boardEvals.reduce((sum, e) => sum + e.visibility.length, 0) || 1;
  const acc = zeroScore();
  for (const e of boardEvals) {
    const weight = e.visibility.length / totalItems;
    acc.groupGap += e.score.groupGap * weight;
    acc.groupOverlap += e.score.groupOverlap * weight;
    acc.keyRegion += e.score.keyRegion * weight;
    acc.whitespace += e.score.whitespace * weight;
    acc.visualWeight += e.score.visualWeight * weight;
    acc.scale += e.score.scale * weight;
    acc.stability += e.score.stability * weight;
    acc.visibilityMargin += e.score.visibilityMargin * weight;
  }
  // Board subtotals have already been normalized over applicable terms.
  // Give equal weight to the mean and to the weakest board.
  acc.total = Math.round(1e4 * aggregateUtility(boardEvals.map(e => e.score.total / 100)) * 100) / 1e4;
  return { pass: failures.length === 0, failures, score: acc, boardEvals };
}

function worstVisibility(e: BoardEvaluation, group: 'main' | 'bag' | 'accessory'): number | null {
  let worst = Infinity;
  for (const m of e.visibility) {
    const isMain = m.role === 'outer' || m.role === 'top' || m.role === 'one_piece' || m.role === 'bottom' || m.role === 'shoes';
    const isBag = m.role === 'bag';
    if (group === 'main' && isMain) worst = Math.min(worst, m.visibility);
    else if (group === 'bag' && isBag) worst = Math.min(worst, m.visibility, m.bodyVisibility);
    else if (group === 'accessory' && !isMain && !isBag) worst = Math.min(worst, m.visibility);
  }
  return Number.isFinite(worst) ? worst : null;
}

/**
 * Jointly solve a deterministic collage scene for any number of garments,
 * shoes, bags and accessories. Missing-image items are omitted and degrade.
 */
export function solveCollageScene(items: readonly LayoutItem[]): ScenePlan {
  const omissions: number[] = [];
  const baseReasons: string[] = [];
  const pending: PendingAtom[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.hasImage === false) {
      omissions.push(i);
      baseReasons.push(`missing-image:${labelFor(item)}`);
      continue;
    }
    const role = sceneRole(item);
    const zone = bodyZoneForItem(item);
    const isSock = isSockLikeItem(item);
    pending.push({
      item,
      index: i,
      key: stableSortKey(item),
      label: labelFor(item),
      role,
      zone,
      isSockLike: isSock,
    });
  }
  pending.sort((a, b) => {
    const cmp = cmpText(a.key, b.key);
    if (cmp !== 0) return cmp;
    return a.index - b.index;
  });

  const atoms: SceneAtom[] = [];
  const prepReasons: string[] = [...baseReasons];
  pending.forEach((p, orderIndex) => {
    const natural = resolveNatural(p.item, p.role);
    // Use the same evidence for pose and size. A short hiking boot belongs
    // under the hem, while only a tall boot needs space beside the leg.
    const isTallBoot = p.role === 'shoes' && natural.axis === 'height';
    const bagTier = p.role === 'bag' ? bagTierFor(natural) : undefined;
    const built = createSceneAtom({
      item: p.item,
      index: p.index,
      orderIndex,
      key: p.key,
      label: p.label,
      role: p.role,
      zone: p.zone,
      natural,
      bagTier,
      isTallBoot,
      isSockLike: p.isSockLike,
    });
    prepReasons.push(...built.reasons);
    atoms.push(built.atom);
  });

  if (items.length === 0) {
    return {
      state: 'empty',
      boards: [],
      omissions: [],
      reasons: ['empty'],
      audit: emptyAudit(),
    };
  }
  if (atoms.length === 0) {
    const reasons = [...new Set([...prepReasons, 'no-imaged-items'])].sort(cmpText);
    return {
      state: 'degraded',
      boards: [],
      omissions,
      reasons,
      audit: emptyAudit(),
    };
  }

  const segments = planSceneBoards(atoms);
  const candidates = buildSceneCandidates(atoms, segments).slice(0, SCENE_BUDGET.maxInitialCandidates);
  const isSingle = atoms.length === 1;
  const pureAccessories = atoms.every((a) => a.role === 'accessory' || a.role === 'hat');
  const scaleKind: 'ordinary' | 'accessory' = isSingle || pureAccessories ? 'accessory' : 'ordinary';
  const cap = scaleKind === 'accessory' ? SCENE_ACCESSORY_MAX_SCALE : SCENE_ORDINARY_MAX_SCALE;

  const runtimes: CandidateRuntime[] = candidates.map((candidate) => {
    const frames = candidate.boards.map((b) => computeNaturalBoardFrame(atoms, b.ids, b.positions, b.meta));
    const scale = computeCandidateScale(frames, cap);
    const boards: BoardRuntime[] = candidate.boards.map((composed, i) => {
      const frame = frames[i]!;
      const placed = placeBoardItems(atoms, composed.ids, composed.positions, composed.meta, frame, scale);
      return { composed, frame, scale, placed, meta: composed.meta };
    });
    return { candidate, scale, scaleKind, boards };
  });

  // ---- Coarse pre-filter (small grid / coarse alpha subsets) ----
  let coarseEvals = 0;
  for (const rt of runtimes) {
    rt.coarse = evaluateRuntime(rt, 'coarse');
    coarseEvals += 1 + refineScale(rt, atoms);
  }
  const ranked = runtimes.map((rt, index) => ({ rt, index })).sort((a, b) => {
    const ac = a.rt.coarse!;
    const bc = b.rt.coarse!;
    if (ac.pass !== bc.pass) return ac.pass ? -1 : 1;
    if (ac.failures.length !== bc.failures.length) return ac.failures.length - bc.failures.length;
    if (Math.abs(ac.score.total - bc.score.total) > 1e-9) return bc.score.total - ac.score.total;
    return a.index - b.index;
  });
  const fineLimit = Math.min(SCENE_BUDGET.maxFineEvals, ranked.length);
  let fineEvals = 0;
  for (let k = 0; k < fineLimit; k += 1) {
    const rt = ranked[k]!.rt;
    rt.fine = evaluateRuntime(rt, 'fine');
    fineEvals += 1;
  }
  const fineRanked = ranked.slice(0, fineLimit).sort((a, b) => {
    const af = a.rt.fine!;
    const bf = b.rt.fine!;
    if (af.pass !== bf.pass) return af.pass ? -1 : 1;
    if (af.failures.length !== bf.failures.length) return af.failures.length - bf.failures.length;
    if (Math.abs(af.score.total - bf.score.total) > 1e-9) return bf.score.total - af.score.total;
    return a.index - b.index;
  });
  const leader = fineRanked[0]!;
  // Filter once against the leader to avoid a non-transitive fuzzy comparator.
  const close = fineRanked.filter(({rt}) => rt.fine!.pass &&
    leader.rt.fine!.score.total - rt.fine!.score.total <= .50000001);
  const best = close.sort((a, b) =>
    a.rt.boards.length - b.rt.boards.length ||
    Math.abs(a.rt.scale - 1) - Math.abs(b.rt.scale - 1) ||
    b.rt.fine!.score.total - a.rt.fine!.score.total || a.index - b.index)[0] ?? leader;
  const bestRt = best.rt;
  const bestFine = bestRt.fine!;

  const plannedBoards: SceneBoard[] = bestRt.boards.map((b) => ({
    topology: b.composed.topology,
    placements: b.placed.map((p) => p.placement),
  }));

  const state: ScenePlan['state'] = omissions.length > 0 || !bestFine.pass || bestRt.scale < SCENE_MIN_SCALE - 1e-9 || atoms.some(a => a.mask.source !== 'alpha') ? 'degraded' : 'ready';
  const reasons: string[] = [...prepReasons];
  if (plannedBoards.length > 1) reasons.push(`split-boards:${plannedBoards.length}`);
  if (bestRt.scale < SCENE_MIN_SCALE - 1e-9) reasons.push('scale-below-0.52');
  else if (scaleKind === 'ordinary' && bestRt.scale < SCENE_PREFERRED_MIN - 1e-9) reasons.push('scale-below-preferred');
  if (!bestFine.pass) {
    for (const failure of bestFine.failures) reasons.push(`degraded:${failure}`);
  }
  const sortedReasons = [...new Set(reasons)].sort(cmpText);

  const estimatedMasks = atoms.filter((a) => a.mask.source !== 'alpha').map((a) => a.label);
  const boardAudits: SceneBoardAudit[] = bestRt.boards.map((b, i) => {
    const e = bestFine.boardEvals[i]!;
    // An unknown foreground can cover any item on this board.
    const measured = b.placed.every(p => p.atom.mask.source === 'alpha');
    return {
      topology: b.composed.topology,
      occupancy: e.occupancy,
      centroid: e.centroid,
      failures: [...e.failures],
      worstMain: measured ? worstVisibility(e, 'main') : null,
      worstBag: measured ? worstVisibility(e, 'bag') : null,
      worstAccessory: measured ? worstVisibility(e, 'accessory') : null,
      score: e.score.total,
    };
  });

  return {
    state,
    scale: bestRt.scale,
    boards: plannedBoards,
    omissions,
    reasons: sortedReasons,
    audit: {
      initialCandidates: candidates.length,
      coarseEvals,
      fineEvals,
      boards: plannedBoards.length,
      imagedItems: atoms.length,
      scaleKind,
      chosenCandidate: best.index,
      estimatedMasks,
      score: bestFine.score.total,
      scoreComponents: bestFine.score,
      failures: [...bestFine.failures],
      boardAudits,
    },
  };
}
