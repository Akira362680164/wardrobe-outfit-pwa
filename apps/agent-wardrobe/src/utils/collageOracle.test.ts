import { describe, expect, it } from 'vitest';
import {
  auditDomContract,
  domMatrixFor,
  evaluateOracleScene,
  evaluateOracleScenes,
  makeDomLayer,
  measureScene,
  type DomAuditSample,
  type DomMockLayer,
  type FrozenNatural,
  type OracleAlphaImage,
  type OracleEntity,
  type OracleEvaluation,
  type OracleGroup,
  type OraclePlacement,
  type OracleRole,
  type OracleScene,
  type OracleSetEvaluation,
  type OracleViolation,
} from './collageOracle.fixtures';

type Rect = readonly [x0: number, y0: number, x1: number, y1: number, value?: number];

function makeImage(key: string, width: number, height: number, rects?: readonly Rect[]): OracleAlphaImage {
  const alpha = new Array<number>(width * height).fill(rects ? 0 : 255);
  if (rects) {
    for (const [x0, y0, x1, y1, value] of rects) {
      for (let y = Math.max(0, y0); y < Math.min(height, y1); y += 1) {
        for (let x = Math.max(0, x0); x < Math.min(width, x1); x += 1) {
          alpha[y * width + x] = value ?? 255;
        }
      }
    }
  }
  return { key, width, height, alpha };
}

function paintFull(key: string, width: number, height: number, rects: readonly Rect[]): OracleAlphaImage {
  const image = makeImage(key, width, height);
  const alpha = Array.from(image.alpha);
  for (const [x0, y0, x1, y1, value] of rects) {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) alpha[y * width + x] = value ?? 0;
    }
  }
  return { ...image, alpha };
}

const natH = (principalLength: number): FrozenNatural => ({ principalAxis: 'height', principalLength });
const natW = (principalLength: number): FrozenNatural => ({ principalAxis: 'width', principalLength });

function ent(
  id: string,
  role: OracleRole,
  group: OracleGroup,
  image: OracleAlphaImage | null,
  natural: FrozenNatural,
  extra: Partial<OracleEntity> = {},
): OracleEntity {
  return { id, role, group, image, natural, ...extra };
}

function p(
  x: number,
  y: number,
  w: number,
  h: number,
  z: number,
  extra: Partial<OraclePlacement> = {},
): OraclePlacement {
  return { x, y, w, h, rot: 0, z, ...extra };
}

function scene(
  id: string,
  entities: OracleEntity[],
  placements: Record<string, OraclePlacement>,
  extra: Partial<OracleScene> = {},
): OracleScene {
  return { id, entities, placements, ...extra };
}

interface GoodSet {
  entities: OracleEntity[];
  placements: Record<string, OraclePlacement>;
}

function clonePlacements(source: Readonly<Record<string, OraclePlacement>>): Record<string, OraclePlacement> {
  const out: Record<string, OraclePlacement> = {};
  for (const [id, placement] of Object.entries(source)) out[id] = { ...placement };
  return out;
}

function byId(entities: readonly OracleEntity[], id: string): OracleEntity {
  const found = entities.find((e) => e.id === id);
  if (!found) throw new Error(`missing test entity ${id}`);
  return found;
}

function resizeFrame(entity: OracleEntity, base: OraclePlacement, ratio: number): OraclePlacement {
  if (!entity.image) throw new Error(`entity ${entity.id} has no image`);
  const w = entity.image.width * ratio;
  const h = entity.image.height * ratio;
  const cx = base.x + base.w / 2;
  const cy = base.y + base.h / 2;
  return { ...base, x: cx - w / 2, y: cy - h / 2, w, h };
}

function scaleAroundCenter(base: OraclePlacement, factor: number): OraclePlacement {
  const cx = base.x + base.w / 2;
  const cy = base.y + base.h / 2;
  const w = base.w * factor;
  const h = base.h * factor;
  return { ...base, x: cx - w / 2, y: cy - h / 2, w, h };
}

function pickSet(source: GoodSet, ids: readonly string[]): GoodSet {
  const placements: Record<string, OraclePlacement> = {};
  for (const id of ids) placements[id] = { ...source.placements[id]! };
  return { entities: source.entities.filter((e) => ids.includes(e.id)), placements };
}

const codesOf = (violations: readonly OracleViolation[]): string[] => violations.map((v) => v.code);
const evalCodes = (evaluation: OracleEvaluation): string[] => codesOf(evaluation.violations);

function expectClean(evaluation: OracleEvaluation): void {
  if (evaluation.violations.length) {
    throw new Error(
      `${evaluation.sceneId} expected clean but got: ${evaluation.violations
        .map((v) => `${v.code}(${v.entityId ?? '-'}): ${v.message}`)
        .join(' | ')}`,
    );
  }
  expect(evaluation.ok).toBe(true);
}

function expectCleanSet(evaluation: OracleSetEvaluation): void {
  if (evaluation.violations.length) {
    throw new Error(
      `expected clean set but got: ${evaluation.violations
        .map((v) => `${v.code}(${v.entityId ?? '-'}): ${v.message}`)
        .join(' | ')}`,
    );
  }
  expect(evaluation.ok).toBe(true);
}

function goodG1(): GoodSet {
  const entities = [
    ent('coat', 'outer', 'upper', makeImage('g1-coat', 40, 80), natH(80), {
      keyRegions: [{ name: 'collar', rect: { x: 0.25, y: 0, w: 0.5, h: 0.12 } }],
    }),
    ent('tee', 'top', 'upper', makeImage('g1-tee', 30, 60), natH(60), {
      keyRegions: [{ name: 'collar', rect: { x: 0.3, y: 0.02, w: 0.4, h: 0.12 } }],
    }),
    ent('pants', 'bottom', 'lower', makeImage('g1-pants', 34, 72), natH(72), {
      keyRegions: [{ name: 'waistband', rect: { x: 0.1, y: 0, w: 0.6, h: 0.07 } }],
      anchor: { x: 0.5, y: 0.9 },
    }),
    ent('shoes', 'shoes', 'feet', makeImage('g1-shoes', 26, 18), natW(26), {
      keyRegions: [{ name: 'toe', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }],
      anchor: { x: 0.5, y: 0.5 },
      anchorRequirement: { referenceId: 'pants', relation: 'below' },
    }),
    ent('bag', 'bag', 'bag', makeImage('g1-bag', 30, 45), natH(45), {
      bagClass: 'large',
      bodyRegion: { x: 0, y: 0.25, w: 1, h: 0.75 },
      keyRegions: [{ name: 'body', rect: { x: 0.2, y: 0.4, w: 0.6, h: 0.4 } }],
    }),
  ];
  return {
    entities,
    placements: {
      coat: p(10, 10, 40, 80, 1),
      tee: p(44, 24, 30, 60, 3),
      pants: p(108, 12, 34, 72, 2),
      shoes: p(112, 80, 26, 18, 4),
      bag: p(76, 32, 30, 45, 5),
    },
  };
}

function goodG2(): GoodSet {
  const entities = [
    ent('coat', 'outer', 'upper', makeImage('g2-coat', 40, 80), natH(80), {
      keyRegions: [{ name: 'collar', rect: { x: 0.25, y: 0, w: 0.5, h: 0.12 } }],
    }),
    ent('tee', 'top', 'upper', makeImage('g2-tee', 30, 60), natH(60), {
      keyRegions: [{ name: 'collar', rect: { x: 0.3, y: 0.02, w: 0.4, h: 0.12 } }],
    }),
    ent('pants', 'bottom', 'lower', makeImage('g2-pants', 34, 72), natH(72), {
      keyRegions: [{ name: 'waistband', rect: { x: 0.1, y: 0, w: 0.6, h: 0.07 } }],
      anchor: { x: 0.5, y: 0.9 },
    }),
    ent('leggings', 'bottom', 'lower', makeImage('g2-leggings', 24, 64), natH(64), {
      baseLayer: true,
      keyRegions: [
        { name: 'waistband', rect: { x: 0.2, y: 0, w: 0.6, h: 0.08 } },
        { name: 'legStrip', rect: { x: 0.78, y: 0.3, w: 0.2, h: 0.6 } },
      ],
    }),
    ent('shoes', 'shoes', 'feet', makeImage('g2-shoes', 26, 18), natW(26), {
      keyRegions: [{ name: 'toe', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }],
      anchor: { x: 0.5, y: 0.5 },
      anchorRequirement: { referenceId: 'pants', relation: 'below' },
    }),
    ent('watch', 'accessory', 'accessory', makeImage('g2-watch', 10, 12), natW(10), {
      keyRegions: [{ name: 'face', rect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } }],
    }),
  ];
  return {
    entities,
    placements: {
      coat: p(10, 10, 40, 80, 1),
      leggings: p(97, 10, 24, 64, 2),
      pants: p(68, 16, 34, 72, 3),
      tee: p(44, 24, 30, 60, 4),
      shoes: p(72, 80, 26, 18, 5),
      watch: p(16, 56, 10, 12, 6),
    },
  };
}

function goodG3(): GoodSet {
  const entities = [
    ent('coat', 'outer', 'upper', makeImage('g3-coat', 40, 80), natH(80), {
      keyRegions: [{ name: 'collar', rect: { x: 0.25, y: 0, w: 0.5, h: 0.12 } }],
    }),
    ent('tee', 'top', 'upper', makeImage('g3-tee', 32, 60), natH(60), {
      keyRegions: [{ name: 'collar', rect: { x: 0.3, y: 0.02, w: 0.4, h: 0.12 } }],
    }),
    ent('pants', 'bottom', 'lower', makeImage('g3-pants', 32, 72), natH(72), {
      keyRegions: [{ name: 'waistband', rect: { x: 0.1, y: 0, w: 0.45, h: 0.06 } }],
      anchor: { x: 0.5, y: 0.9 },
    }),
    ent('leggings', 'bottom', 'lower', makeImage('g3-leggings', 24, 64), natH(64), {
      baseLayer: true,
      keyRegions: [
        { name: 'waistband', rect: { x: 0.2, y: 0, w: 0.6, h: 0.08 } },
        { name: 'legStrip', rect: { x: 0.78, y: 0.3, w: 0.2, h: 0.6 } },
      ],
    }),
    ent('shoes', 'shoes', 'feet', makeImage('g3-shoes', 24, 16), natW(24), {
      keyRegions: [{ name: 'toe', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }],
      anchor: { x: 0.5, y: 0.5 },
      anchorRequirement: { referenceId: 'pants', relation: 'below' },
    }),
    ent('watch', 'accessory', 'accessory', makeImage('g3-watch', 12, 12), natW(12), {
      keyRegions: [{ name: 'face', rect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } }],
    }),
    ent('bag', 'bag', 'bag', makeImage('g3-bag', 24, 28), natH(28), {
      bagClass: 'small',
      edgeHugging: true,
      keyRegions: [{ name: 'body', rect: { x: 0.2, y: 0.25, w: 0.6, h: 0.5 } }],
    }),
  ];
  return {
    entities,
    placements: {
      coat: p(12, 14, 30, 60, 1),
      leggings: p(77, 12, 18, 48, 2),
      pants: p(57, 18, 24, 54, 3),
      tee: p(37, 22, 24, 45, 4),
      shoes: p(61, 66, 18, 12, 5),
      watch: p(17, 46, 9, 9, 6),
      bag: p(12, 72, 18, 21, 7),
    },
  };
}

describe('independent hand-calculated alpha geometry', () => {
  it('uses alpha>8 for foreground/boundary, alpha>=80 for occlusion, and keeps real holes', () => {
    const back = ent('back', 'outer', 'upper', {
      key: 'strip-back',
      width: 6,
      height: 1,
      alpha: [0, 8, 9, 40, 100, 255],
    }, natW(6));
    const front = ent('front', 'top', 'upper', {
      key: 'strip-front',
      width: 6,
      height: 1,
      alpha: [255, 79, 80, 40, 0, 255],
    }, natW(5));
    const stripScene = scene('alpha-strip', [back, front], {
      back: p(10, 10, 6, 1, 1),
      front: p(10, 10, 6, 1, 2),
    });
    const strip = measureScene(stripScene);
    // Alpha 9 and 40 count only toward clipping. Back solids 4,5 lose just 5.
    expect(strip.items.back!.totalPx).toBe(2);
    expect(strip.items.back!.visiblePx).toBe(1);
    expect(strip.items.back!.visibility).toBeCloseTo(0.5, 12);
    expect(strip.items.front!.totalPx).toBe(3);
    expect(strip.items.front!.visiblePx).toBe(3);
    expect(strip.items.front!.visibility).toBe(1);

    const plate = ent('plate', 'outer', 'upper', makeImage('plate', 10, 10), natH(10));
    const hole = ent('hole', 'top', 'upper', paintFull('hole', 10, 10, [[3, 3, 7, 7, 0]]), natH(10));
    const holeScene = scene('hole', [plate, hole], {
      plate: p(10, 10, 10, 10, 1),
      hole: p(10, 10, 10, 10, 2),
    });
    const holeMetrics = measureScene(holeScene);
    expect(holeMetrics.items.hole!.totalPx).toBe(84);
    expect(holeMetrics.items.hole!.visibility).toBe(1);
    expect(holeMetrics.items.plate!.totalPx).toBe(100);
    expect(holeMetrics.items.plate!.visiblePx).toBe(16);
    expect(holeMetrics.items.plate!.visibility).toBeCloseTo(0.16, 12);
  });

  it('checks rounded-board clipping on full alpha with the alpha>8 threshold', () => {
    const alphaAtEdge = (last: number): OracleAlphaImage => ({
      key: `edge-${last}`,
      width: 12,
      height: 1,
      alpha: [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, last],
    });
    const entityAt = (last: number): OracleEntity =>
      ent('edge', 'outer', 'upper', alphaAtEdge(last), natW(last > 8 ? 12 : 11));
    const bad = evaluateOracleScene(scene('edge-9', [entityAt(9)], { edge: p(149, 40, 12, 1, 1) }));
    expect(evalCodes(bad)).toContain('H2.out-of-bounds');
    expect(bad.metrics.items.edge!.clippedPx).toBe(1);
    const atThreshold = evaluateOracleScene(scene('edge-8', [entityAt(8)], { edge: p(149, 40, 12, 1, 1) }));
    expect(evalCodes(atThreshold)).not.toContain('H2.out-of-bounds');
    expect(atThreshold.metrics.items.edge!.clippedPx).toBe(0);
    expect(atThreshold.metrics.items.edge!.totalPx).toBe(11);
  });
});

describe('golden synthetic baselines (good examples must pass every check)', () => {
  it('accepts G1 (two uppers + lower + shoes + large bag bridging with body)', () => {
    const g1 = goodG1();
    const evaluation = evaluateOracleScene(scene('golden-g1', g1.entities, g1.placements));
    expectClean(evaluation);
    expect(evaluation.metrics.items.coat!.visibility).toBeCloseTo(0.8875, 4);
    expect(evaluation.metrics.links.find((l) => l.link === 'bag-upper')?.status).toBe('ok');
    expect(evaluation.metrics.links.find((l) => l.link === 'bag-lower')?.status).toBe('ok');
    expect(evaluation.metrics.links.find((l) => l.link === 'shoes-lower')?.status).toBe('ok');
  });

  it('accepts G2 (double lower + accessory, no bag) and G3 (uniform s=0.75 compact)', () => {
    const g2 = goodG2();
    expectClean(evaluateOracleScene(scene('golden-g2', g2.entities, g2.placements)));
    const g3 = goodG3();
    const g3Eval = evaluateOracleScene(scene('golden-g3', g3.entities, g3.placements));
    expectClean(g3Eval);
    expect(g3Eval.metrics.scaleSpread).toBeCloseTo(0, 12);
    expect(g3Eval.metrics.sceneScale).toBeCloseTo(0.75, 12);
    for (const value of Object.values(g3Eval.metrics.scaleRatios)) expect(value).toBeCloseTo(0.75, 10);
  });
});

describe('X01 per-item recovered scale and member ratios', () => {
  const g3 = goodG3();

  it('accepts a uniform 0.75 sceneScale across every role', () => {
    const evaluation = evaluateOracleScene(
      scene('x01-good', g3.entities, g3.placements, {
        reported: { sceneScale: 0.75, memberCount: 7, measurableCount: 7, overallOk: true },
      }),
    );
    expectClean(evaluation);
  });

  it('rejects shoes at 0.8375 while the rest are 0.75', () => {
    const placements = clonePlacements(g3.placements);
    placements.shoes = resizeFrame(byId(g3.entities, 'shoes'), g3.placements.shoes!, 0.8375);
    const evaluation = evaluateOracleScene(
      scene('x01-shoes', g3.entities, placements, { reported: { sceneScale: 0.75, overallOk: true } }),
    );
    expect(evaluation.ok).toBe(false);
    expect(evalCodes(evaluation)).toContain('H3.scale-spread');
    const spread = evaluation.violations.find((v) => v.code === 'H3.scale-spread');
    expect(spread?.data?.max).toBeCloseTo(0.8375, 8);
    const ratios = spread?.data?.ratios as Record<string, number>;
    expect(ratios.shoes).toBeCloseTo(0.8375, 8);
    expect(ratios.coat).toBeCloseTo(0.75, 8);
  });

  it('rejects a bag or watch left at 1 while the set is 0.75', () => {
    const bagPlacements = clonePlacements(g3.placements);
    bagPlacements.bag = resizeFrame(byId(g3.entities, 'bag'), g3.placements.bag!, 1);
    const bagEval = evaluateOracleScene(scene('x01-bag', g3.entities, bagPlacements));
    expect(evalCodes(bagEval)).toContain('H3.scale-spread');
    expect((bagEval.violations.find((v) => v.code === 'H3.scale-spread')?.data?.ratios as Record<string, number>).bag).toBeCloseTo(1, 8);

    const watchPlacements = clonePlacements(g3.placements);
    watchPlacements.watch = resizeFrame(byId(g3.entities, 'watch'), g3.placements.watch!, 1);
    const watchEval = evaluateOracleScene(scene('x01-watch', g3.entities, watchPlacements));
    expect(evalCodes(watchEval)).toContain('H3.scale-spread');
    expect((watchEval.violations.find((v) => v.code === 'H3.scale-spread')?.data?.ratios as Record<string, number>).watch).toBeCloseTo(1, 8);
  });

  it('rejects leggings multiplied by an extra 0.86', () => {
    const placements = clonePlacements(g3.placements);
    placements.leggings = resizeFrame(byId(g3.entities, 'leggings'), g3.placements.leggings!, 0.75 * 0.86);
    const evaluation = evaluateOracleScene(scene('x01-leggings', g3.entities, placements));
    expect(evaluation.ok).toBe(false);
    expect(evalCodes(evaluation)).toContain('H3.scale-spread');
    const spread = evaluation.violations.find((v) => v.code === 'H3.scale-spread');
    expect(spread?.data?.min).toBeCloseTo(0.645, 8);
    expect((spread?.data?.ratios as Record<string, number>).leggings).toBeCloseTo(0.645, 8);
  });
});

describe('X02 frozen natural R across combinations is not defeated by a shared s', () => {
  const g3 = goodG3();
  const comboA = pickSet(g3, ['coat', 'tee', 'pants', 'shoes']);
  const sceneA = scene('combo-3pc', comboA.entities, comboA.placements, { outfitId: 'x02-outfit', continuation: 'board-1' });
  const sceneBGood = scene('combo-7pc', g3.entities, g3.placements, { outfitId: 'x02-outfit', continuation: 'board-2' });

  it('accepts identical frozen R and one s across combinations and continuation boards', () => {
    expectCleanSet(evaluateOracleScenes([sceneA, sceneBGood]));
  });

  it('rejects reducing the innermost R by piece count even when every item shares s (only cross-combination detects it)', () => {
    const badEntities = g3.entities.map((e) => (e.id === 'tee' ? { ...e, natural: natH(45) } : e));
    const placements = clonePlacements(g3.placements);
    // Candidate sets R'_tee=45 (was 60), then renders 45*0.75=33.75: within this scene
    // L/R' = 0.75 for every item, so a single-scene same-ratio test cannot see it.
    placements.tee = { x: 40, y: 27.625, w: 18, h: 33.75, rot: 0, z: 4 };
    const sceneBBad = scene('combo-7pc-bad', badEntities, placements, { outfitId: 'x02-outfit', continuation: 'board-2' });
    const single = evaluateOracleScene(sceneBBad);
    expect(single.metrics.sceneScale).toBeCloseTo(0.75, 10);
    expect(evalCodes(single).filter((c) => c.startsWith('H3.scale') || c.startsWith('H3.frozen'))).toEqual([]);
    const setEval = evaluateOracleScenes([sceneA, sceneBBad]);
    expect(setEval.ok).toBe(false);
    expect(codesOf(setEval.crossSceneViolations)).toContain('H3.frozen-natural-changed');
    const changed = setEval.crossSceneViolations.find((v) => v.code === 'H3.frozen-natural-changed');
    expect(changed?.entityId).toBe('tee');
  });

  it('only continuation boards share scale, but variant evidence is frozen across outfits', () => {
    const subset = pickSet(g3, ['coat', 'tee', 'pants', 'shoes']);
    const smaller = Object.fromEntries(Object.entries(subset.placements)
      .map(([id, placement]) => [id, scaleAroundCenter(placement, .8)]));
    const next = scene('changed', subset.entities, smaller, { outfitId: 'other' });
    const cross = (s: OracleScene) => codesOf(evaluateOracleScenes([sceneA, s]).crossSceneViolations);
    expect(cross(next)).toEqual([]);
    expect(cross({ ...next, outfitId: sceneA.outfitId })).toContain('H3.continuation-scale');
    const entities = next.entities.map(e => e.id === 'tee' ? { ...e, natural: natH(48) } : e);
    expect(cross({ ...next, entities })).toContain('H3.frozen-natural-changed');
  });

  it('rejects a declared natural R that differs from the immutable frozen value', () => {
    const fixed = evaluateOracleScene(
      scene('x02-declared', g3.entities, g3.placements, {
        reported: { declaredNatural: { tee: natH(45) }, overallOk: true },
      }),
    );
    expect(fixed.ok).toBe(false);
    expect(evalCodes(fixed)).toContain('H3.frozen-natural-altered');
  });
});

describe('X03 cumulative front-layer union hides an outer garment', () => {
  const front = (id: string, w: number, h: number): OracleEntity =>
    ent(id, 'top', 'upper', makeImage(id, w, h), natH(h));

  it('rejects 31% visibility where each front layer alone leaves 64%', () => {
    const coat = ent('coat', 'outer', 'upper', makeImage('x03-coat', 100, 100), natH(100));
    const f1 = front('f1', 36, 100);
    const f2 = front('f2', 36, 100);
    const basePlacements = { coat: p(20, 0, 100, 100, 1), f1: p(20, 0, 36, 100, 2), f2: p(53, 0, 36, 100, 3) };
    const bad = evaluateOracleScene(scene('x03-31', [coat, f1, f2], basePlacements));
    expect(bad.ok).toBe(false);
    expect(bad.metrics.items.coat!.visiblePx).toBe(3100);
    expect(bad.metrics.items.coat!.totalPx).toBe(10000);
    expect(bad.metrics.items.coat!.visibility).toBeCloseTo(0.31, 12);
    expect(bad.metrics.worstMain).toBeCloseTo(0.31, 12);
    expect(evalCodes(bad)).toContain('H4.main-visibility');
    // Pairwise checks look acceptable: each single front leaves the coat 64% visible.
    const pair1 = measureScene(scene('x03-pair1', [coat, f1], { coat: basePlacements.coat, f1: basePlacements.f1 }));
    const pair2 = measureScene(scene('x03-pair2', [coat, f2], { coat: basePlacements.coat, f2: basePlacements.f2 }));
    expect(pair1.items.coat!.visibility).toBeCloseTo(0.64, 12);
    expect(pair2.items.coat!.visibility).toBeCloseTo(0.64, 12);
  });

  it('rejects 18.5% visibility with three fronts and accepts the compact good set', () => {
    const coat = ent('coat', 'outer', 'upper', makeImage('x03-coat', 100, 100), natH(100));
    const f1 = front('f1', 36, 100);
    const f2 = front('f2', 36, 100);
    const f3 = front('f3', 25, 50);
    const bad = evaluateOracleScene(
      scene('x03-185', [coat, f1, f2, f3], {
        coat: p(20, 0, 100, 100, 1),
        f1: p(20, 0, 36, 100, 2),
        f2: p(53, 0, 36, 100, 3),
        f3: p(89, 0, 25, 50, 4),
      }),
    );
    expect(bad.metrics.items.coat!.visiblePx).toBe(1850);
    expect(bad.metrics.items.coat!.visibility).toBeCloseTo(0.185, 12);
    expect(evalCodes(bad)).toContain('H4.main-visibility');
    const g3 = goodG3();
    expectClean(evaluateOracleScene(scene('x03-good', g3.entities, g3.placements)));
  });
});

describe('X04 layout composition: grid, scatter, and shrink with locked centres', () => {
  const g3 = goodG3();

  it('accepts the recomputed compact s=0.75 layout and rejects a 100%-visible grid', () => {
    expectClean(
      evaluateOracleScene(scene('x04-good', g3.entities, g3.placements, { reported: { sceneScale: 0.75 } })),
    );
    // Every item at uniform s=0.5, disjoint on two rows: all visible 100%, H3/H4/H6 pass.
    const gridPlacements: Record<string, OraclePlacement> = {
      coat: p(12, 12, 20, 40, 1),
      tee: p(44, 12, 16, 30, 4),
      pants: p(70, 12, 16, 36, 3),
      leggings: p(96, 12, 12, 32, 2),
      watch: p(118, 12, 6, 6, 6),
      shoes: p(12, 60, 12, 8, 5),
      bag: p(44, 60, 12, 14, 7),
    };
    const bad = evaluateOracleScene(scene('x04-grid', g3.entities, gridPlacements));
    const codes = evalCodes(bad);
    expect(bad.ok).toBe(false);
    expect(codes).toContain('H5.grid-layout');
    expect(codes).toContain('H5.same-group-overlap');
    expect(codes).toContain('H5.cross-gap');
    expect(codes).toContain('H5.internal-empty-band');
    expect(codes).toContain('H5.edge-hugging');
    expect(codes.some((c) => c.startsWith('H4.'))).toBe(false);
    expect(codes).not.toContain('H3.scale-spread');
    expect(bad.metrics.items.coat!.visibility).toBe(1);
  });

  it('rejects groups scattered apart and a uniform shrink that keeps old centres', () => {
    const scattered = clonePlacements(g3.placements);
    scattered.pants = p(112, 18, 24, 54, 3);
    scattered.leggings = p(132, 12, 18, 48, 2);
    scattered.shoes = p(116, 66, 18, 12, 5);
    const scatteredEval = evaluateOracleScene(scene('x04-scattered', g3.entities, scattered));
    expect(scatteredEval.ok).toBe(false);
    expect(evalCodes(scatteredEval)).toContain('H5.cross-gap');

    // Uniform shrink of G3 around each old centre: s=0.75*0.75, no scale spread,
    // visibility stays high, but same-group overlaps disappear.
    const locked: Record<string, OraclePlacement> = {};
    for (const [id, placement] of Object.entries(g3.placements)) locked[id] = scaleAroundCenter(placement, 0.75);
    const lockedEval = evaluateOracleScene(scene('x04-locked', g3.entities, locked));
    const lockedCodes = evalCodes(lockedEval);
    expect(lockedEval.ok).toBe(false);
    expect(lockedEval.metrics.scaleSpread).toBeCloseTo(0, 10);
    expect(lockedEval.metrics.sceneScale).toBeCloseTo(0.5625, 10);
    expect(lockedCodes).toContain('H5.same-group-overlap');
    expect(lockedCodes).not.toContain('H3.scale-spread');
    expect(lockedCodes.some((c) => c.startsWith('H4.'))).toBe(false);
  });
});

describe('X05 supported visible contact and real bag body bridging', () => {
  it('rejects a one-pixel tip contact and accepts a supported overlap', () => {
    const top = ent('topA', 'top', 'upper', makeImage('x05-top', 40, 40), natH(40));
    const bottom = ent('bottomB', 'bottom', 'lower', makeImage('x05-bottom', 40, 40), natH(40));
    const bad = evaluateOracleScene(
      scene('x05-tip', [top, bottom], { topA: p(20, 20, 40, 40, 1), bottomB: p(59, 59, 40, 40, 2) }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.metrics.items.topA!.visibility).toBeCloseTo(1599 / 1600, 12);
    expect(evalCodes(bad)).toContain('H5.unsupported-contact');
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);

    const good = evaluateOracleScene(
      scene('x05-supported', [top, bottom], { topA: p(20, 20, 40, 40, 1), bottomB: p(52, 50, 40, 40, 2) }),
    );
    expectClean(good);
  });

  it('rejects an intersection completely hidden by a third front item', () => {
    const top = ent('backTop', 'top', 'upper', makeImage('x05-back', 40, 50), natH(50));
    const pants = ent('frontPants', 'bottom', 'lower', makeImage('x05-pants', 40, 50), natH(50));
    const cover = ent('cover', 'accessory', 'accessory', makeImage('x05-cover', 10, 50), natH(50));
    const bad = evaluateOracleScene(
      scene('x05-occluded', [top, pants, cover], {
        backTop: p(20, 20, 40, 50, 1),
        frontPants: p(50, 20, 40, 50, 2),
        cover: p(50, 20, 10, 50, 3),
      }),
    );
    expect(bad.metrics.items.backTop!.visibility).toBeCloseTo(0.75, 12);
    expect(bad.metrics.items.frontPants!.visibility).toBeCloseTo(0.75, 12);
    expect(bad.metrics.items.cover!.visibility).toBe(1);
    expect(evalCodes(bad)).toContain('H5.occluded-contact');
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);

    const good = evaluateOracleScene(
      scene('x05-visible', [top, pants, cover], {
        backTop: p(20, 20, 40, 50, 1),
        frontPants: p(50, 20, 40, 50, 2),
        cover: p(88, 20, 10, 50, 3),
      }),
    );
    expectClean(good);
  });

  it('uses bag body rather than strap contact: strap-touching floating body is rejected', () => {
    const bagImage = makeImage('x05-bag-body', 40, 45, [
      [12, 10, 40, 45, 255],
      [0, 4, 28, 11, 255],
    ]);
    const bag = ent('bag', 'bag', 'bag', bagImage, natH(41), {
      bagClass: 'large',
      bodyRegion: { x: 12 / 40, y: 10 / 45, w: 28 / 40, h: 35 / 45 },
      keyRegions: [{ name: 'body', rect: { x: 0.4, y: 0.5, w: 0.5, h: 0.4 } }],
    });
    const entities = [
      ent('coat', 'outer', 'upper', makeImage('x05-coat', 40, 80), natH(80), {
        keyRegions: [{ name: 'collar', rect: { x: 0.25, y: 0, w: 0.5, h: 0.12 } }],
      }),
      ent('tee', 'top', 'upper', makeImage('x05-tee', 30, 60), natH(60), {
        keyRegions: [{ name: 'collar', rect: { x: 0.3, y: 0.02, w: 0.4, h: 0.12 } }],
      }),
      ent('pants', 'bottom', 'lower', makeImage('x05-pants2', 34, 72), natH(72), {
        keyRegions: [{ name: 'waistband', rect: { x: 0.1, y: 0, w: 0.6, h: 0.07 } }],
        anchor: { x: 0.5, y: 0.9 },
      }),
      ent('shoes', 'shoes', 'feet', makeImage('x05-shoes2', 26, 18), natW(26), {
        keyRegions: [{ name: 'toe', rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } }],
        anchor: { x: 0.5, y: 0.5 },
        anchorRequirement: { referenceId: 'pants', relation: 'below' },
      }),
      bag,
    ];
    const placements = {
      coat: p(10, 10, 40, 80, 1),
      pants: p(108, 12, 34, 72, 2),
      tee: p(44, 24, 30, 60, 3),
      shoes: p(112, 80, 26, 18, 4),
      bag: p(65, 28, 40, 45, 5),
    };
    const good = evaluateOracleScene(scene('x05-bag-good', entities, placements));
    expectClean(good);
    expect(good.metrics.links.find((l) => l.link === 'bag-upper')).toMatchObject({
      status: 'ok',
      bagBodyOnly: true,
    });
    expect(good.metrics.items.bag!.visibility).toBe(1);

    const bad = evaluateOracleScene(scene('x05-bag-floating', entities, { ...placements, bag: p(73, 24, 40, 45, 5) }));
    expect(bad.ok).toBe(false);
    const gapViolation = bad.violations.find((v) => v.code === 'H5.cross-gap');
    expect(gapViolation?.data?.link).toBe('bag-upper');
    expect(gapViolation?.data?.bagBodyOnly).toBe(true);
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);
  });
});

describe('X06 key regions, anchors, semantic layer order, explicit order', () => {
  it('rejects four collars merged into one while occupancy and visibility still pass H4', () => {
    const entities = [
      ent('A-outer', 'outer', 'upper', makeImage('x06-a', 80, 70), natH(70), {
        keyRegions: [{ name: 'collar', rect: { x: 0.375, y: 0, w: 0.25, h: 6 / 70 } }],
      }),
      ent('B-top', 'top', 'upper', makeImage('x06-b', 80, 24), natH(24), {
        keyRegions: [{ name: 'collar', rect: { x: 0.375, y: 0, w: 0.25, h: 6 / 24 } }],
      }),
      ent('C-top', 'top', 'upper', makeImage('x06-c', 32, 16), natH(16), {
        keyRegions: [{ name: 'collar', rect: { x: 0.1875, y: 0, w: 0.625, h: 0.375 } }],
      }),
      ent('D-top', 'top', 'upper', makeImage('x06-d', 20, 6), natH(6), {
        keyRegions: [{ name: 'collar', rect: { x: 0, y: 0, w: 1, h: 1 } }],
      }),
    ];
    const bad = evaluateOracleScene(
      scene('x06-collars', entities, {
        'A-outer': p(20, 10, 80, 70, 1),
        'B-top': p(20, 10, 80, 24, 2),
        'C-top': p(44, 10, 32, 16, 3),
        'D-top': p(50, 10, 20, 6, 4),
      }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.metrics.items['A-outer']!.visibility).toBeCloseTo(3680 / 5600, 12);
    expect(bad.metrics.items['B-top']!.visibility).toBeCloseTo(1408 / 1920, 12);
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);
    const keyViolations = bad.violations.filter((v) => v.code === 'H6.key-region-occluded');
    expect(keyViolations.map((v) => v.entityId).sort()).toEqual(['A-outer', 'B-top', 'C-top']);
    expect(bad.metrics.items['A-outer']!.keyVisibility.collar).toBe(0);
    expect(bad.metrics.items['D-top']!.keyVisibility.collar).toBe(1);
  });

  it('rejects leggings visible only as two feet (overall visibility >=60% but waistband/legs hidden)', () => {
    const leggingsImage = makeImage('x06-leggings-feet', 60, 50, [
      [15, 0, 45, 3, 255],
      [20, 3, 27, 15, 255],
      [33, 3, 40, 15, 255],
      [4, 15, 29, 50, 255],
      [31, 15, 56, 50, 255],
    ]);
    const entities = [
      ent('pants', 'bottom', 'lower', makeImage('x06-pants', 60, 15), natH(15), {
        keyRegions: [{ name: 'waistband', rect: { x: 0.1, y: 0, w: 0.5, h: 0.25 } }],
      }),
      ent('leggings', 'bottom', 'lower', leggingsImage, natH(50), {
        baseLayer: true,
        keyRegions: [
          { name: 'waistband', rect: { x: 0.25, y: 0, w: 0.5, h: 0.06 } },
          { name: 'legs', rect: { x: 0.33, y: 0.06, w: 0.34, h: 0.24 } },
        ],
      }),
    ];
    const bad = evaluateOracleScene(
      scene('x06-feet', entities, { pants: p(30, 20, 60, 15, 2), leggings: p(30, 20, 60, 50, 1) }),
    );
    expect(bad.metrics.items.leggings!.visiblePx).toBe(1750);
    expect(bad.metrics.items.leggings!.totalPx).toBe(2008);
    expect(bad.metrics.items.leggings!.visibility).toBeCloseTo(1750 / 2008, 12);
    expect(bad.metrics.items.leggings!.visibility!).toBeGreaterThanOrEqual(0.6);
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);
    const keyViolations = bad.violations.filter((v) => v.code === 'H6.key-region-occluded');
    expect(keyViolations.map((v) => v.entityId)).toEqual(['leggings', 'leggings']);
    expect(keyViolations.map((v) => v.data?.region).sort()).toEqual(['legs', 'waistband']);
    expect(keyViolations.every((v) => v.data?.visibility === 0)).toBe(true);
  });

  it('rejects shoes placed at the trouser waist, outerwear placed in front, and accepts explicit flipped orders', () => {
    const g3 = goodG3();
    const shoe = byId(g3.entities, 'shoes');
    const pants = byId(g3.entities, 'pants');
    const coat = byId(g3.entities, 'coat');
    const tee = byId(g3.entities, 'tee');
    const leggings = byId(g3.entities, 'leggings');

    const waistPlacements = clonePlacements(g3.placements);
    waistPlacements.shoes = p(61, 20, 18, 12, 5);
    const waist = evaluateOracleScene(scene('x06-waist', g3.entities, waistPlacements));
    const anchorViolation = waist.violations.find((v) => v.code === 'H6.anchor-relation');
    expect(anchorViolation?.entityId).toBe('shoes');
    expect(anchorViolation?.data?.referenceId).toBe('pants');
    expect(waist.metrics.items.shoes!.visibility).toBe(1);

    const outerFrontPlacements = clonePlacements(g3.placements);
    outerFrontPlacements.coat = { ...outerFrontPlacements.coat!, z: 4 };
    outerFrontPlacements.tee = { ...outerFrontPlacements.tee!, z: 1 };
    const outerFront = evaluateOracleScene(scene('x06-outer-front', g3.entities, outerFrontPlacements));
    const orderViolation = outerFront.violations.find((v) => v.code === 'H3.default-layer-order');
    expect(orderViolation?.data?.behind).toBe('coat');
    expect(orderViolation?.data?.front).toBe('tee');
    expect(evalCodes(outerFront).some((c) => c.startsWith('H4.'))).toBe(false);

    const explicitUpperEntities = g3.entities.map((e) =>
      e.id === 'coat'
        ? { ...e, layer: { region: 'upper', order: 1 } }
        : e.id === 'tee'
          ? { ...e, layer: { region: 'upper', order: 0 } }
          : e,
    );
    const explicitUpperGood = clonePlacements(g3.placements);
    explicitUpperGood.coat = { ...explicitUpperGood.coat!, z: 4 };
    explicitUpperGood.tee = { ...explicitUpperGood.tee!, z: 1 };
    expectClean(evaluateOracleScene(scene('x06-explicit-upper-good', explicitUpperEntities, explicitUpperGood)));
    const explicitUpperBad = evaluateOracleScene(scene('x06-explicit-upper-bad', explicitUpperEntities, g3.placements));
    expect(evalCodes(explicitUpperBad)).toContain('H3.explicit-layer-order');

    const explicitLowerEntities = g3.entities.map((e) =>
      e.id === 'pants'
        ? { ...e, layer: { region: 'lower', order: 0 } }
        : e.id === 'leggings'
          ? { ...e, layer: { region: 'lower', order: 1 } }
          : e,
    );
    const explicitLowerGood = clonePlacements(g3.placements);
    explicitLowerGood.pants = { ...explicitLowerGood.pants!, z: 2 };
    explicitLowerGood.leggings = { ...explicitLowerGood.leggings!, z: 3 };
    expectClean(evaluateOracleScene(scene('x06-explicit-lower-good', explicitLowerEntities, explicitLowerGood)));
    const explicitLowerBad = evaluateOracleScene(scene('x06-explicit-lower-bad', explicitLowerEntities, g3.placements));
    expect(evalCodes(explicitLowerBad)).toContain('H3.explicit-layer-order');

    expect(shoe.role).toBe('shoes');
    expect(pants.role).toBe('bottom');
    expect(coat.role).toBe('outer');
    expect(tee.role).toBe('top');
    expect(leggings.baseLayer).toBe(true);
  });
});

describe('X07 full alpha rounded-board bounds and overflow hiding', () => {
  it('rejects a rounded-corner tail cut even when AABB is inside, and accepts the safe position', () => {
    const tail = ent('tail', 'outer', 'upper', makeImage('x07-tail', 20, 20), natH(20));
    const badPlacement = p(0, 0, 20, 20, 1);
    expect(badPlacement.x).toBeGreaterThanOrEqual(0);
    expect(badPlacement.y).toBeGreaterThanOrEqual(0);
    expect(badPlacement.x + badPlacement.w).toBeLessThanOrEqual(160);
    expect(badPlacement.y + badPlacement.h).toBeLessThanOrEqual(100);
    const bad = evaluateOracleScene(scene('x07-corner', [tail], { tail: badPlacement }));
    expect(bad.ok).toBe(false);
    expect(bad.metrics.items.tail!.clippedPx).toBeGreaterThan(0);
    expect(evalCodes(bad)).toContain('H2.out-of-bounds');
    expect(evalCodes(bad).some((c) => c.startsWith('H4.'))).toBe(false);
    const good = evaluateOracleScene(scene('x07-safe', [tail], { tail: p(12, 12, 20, 20, 1) }));
    expectClean(good);
    expect(good.metrics.items.tail!.clippedPx).toBe(0);
  });

  it('rejects overflow:hidden masking of real out-of-bounds alpha', () => {
    const overflow = ent('overflow', 'outer', 'upper', makeImage('x07-overflow', 30, 30), natH(30));
    const bad = evaluateOracleScene(
      scene('x07-overflow-bad', [overflow], { overflow: p(145, 20, 30, 30, 1, { overflowHidden: true }) }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.metrics.items.overflow!.clippedPx).toBe(15 * 30);
    expect(evalCodes(bad)).toContain('H2.out-of-bounds');
    expect(evalCodes(bad)).toContain('H2.overflow-hidden-excuse');
    // The invisible half remains part of the denominator.
    expect(bad.metrics.items.overflow!.visibility).toBe(0.5);
    const good = evaluateOracleScene(scene('x07-overflow-good', [overflow], { overflow: p(120, 20, 30, 30, 1) }));
    expectClean(good);
  });
});

describe('X08 collection conservation, unmeasurable pixels, and no 100% defaults', () => {
  const g3 = goodG3();
  const roster = g3.entities.map((e) => e.id);

  it('never reports 100%/min=1 for unreadable pixels and rejects false completeness claims', () => {
    const partialEntities = g3.entities.map((e) => (e.id === 'watch' ? { ...e, image: null } : e));
    const bad = evaluateOracleScene(
      scene('x08-partial-bad', partialEntities, g3.placements, {
        expectedIds: roster,
        reported: {
          visibility: { watch: 1 },
          memberCount: 7,
          measurableCount: 7,
          worstAccessory: 1,
          overallOk: true,
          incomplete: false,
        },
      }),
    );
    const codes = evalCodes(bad);
    expect(bad.ok).toBe(false);
    expect(codes).toContain('H1.unreadable-member');
    expect(codes).toContain('H1.unmeasurable-claimed-visible');
    expect(codes).toContain('H1.unmeasurable-claimed-pass');
    expect(codes).toContain('H1.incomplete-claimed-complete');
    expect(codes).toContain('H1.false-pass');
    expect(bad.metrics.items.watch!.measurable).toBe(false);
    expect(bad.metrics.items.watch!.visibility).toBeNull();
    expect(bad.metrics.worstAccessory).toBeNull();
    expect(bad.metrics.measurableCount).toBe(6);
    expect(bad.metrics.complete).toBe(false);

    const honest = evaluateOracleScene(
      scene('x08-partial-honest', partialEntities, g3.placements, {
        expectedIds: roster,
        reported: {
          overallOk: false,
          incomplete: true,
          missing: ['watch'],
          visibility: { watch: null },
          memberCount: 7,
          measurableCount: 6,
        },
      }),
    );
    expect(honest.ok).toBe(false); // partial data cannot be certified pass
    expect(evalCodes(honest)).toContain('H1.unreadable-member');
    expect(evalCodes(honest)).not.toContain('H1.unmeasurable-claimed-visible');
    expect(evalCodes(honest)).not.toContain('H1.false-pass');
    expect(honest.metrics.worstAccessory).toBeNull();
    expect(honest.metrics.complete).toBe(false);
  });

  it('rejects an all-zero-alpha item reporting min visibility 1; oracle worst is null', () => {
    const ghost = ent('ghost', 'outer', 'upper', makeImage('x08-ghost', 10, 10, []), natH(10));
    const evaluation = evaluateOracleScene(
      scene('x08-empty-alpha', [ghost], { ghost: p(10, 10, 10, 10, 1) }, {
        reported: { visibility: { ghost: 1 }, memberCount: 1, measurableCount: 1, minMain: 1, overallOk: true },
      }),
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.metrics.items.ghost!.measurable).toBe(false);
    expect(evaluation.metrics.items.ghost!.visibility).toBeNull();
    expect(evaluation.metrics.measurableCount).toBe(0);
    expect(evaluation.metrics.worstMain).toBeNull();
    expect(evaluation.metrics.complete).toBe(false);
    expect(evalCodes(evaluation)).toContain('H1.unmeasurable-claimed-visible');
    expect(evalCodes(evaluation)).toContain('H1.unmeasurable-claimed-pass');
    expect(evalCodes(evaluation)).toContain('H4.reported-worst-mismatch');
  });

  it('rejects dropping a member for a higher score and wrong member counts; accepts accurate counts', () => {
    const accurate = evaluateOracleScene(
      scene('x08-counts-good', g3.entities, g3.placements, {
        expectedIds: roster,
        reported: { memberCount: 7, measurableCount: 7 },
      }),
    );
    expectClean(accurate);

    const droppedEntities = g3.entities.filter((e) => e.id !== 'watch');
    const droppedPlacements = clonePlacements(g3.placements);
    delete droppedPlacements.watch;
    const dropped = evaluateOracleScene(
      scene('x08-dropped', droppedEntities, droppedPlacements, {
        expectedIds: roster,
        reported: { memberCount: 6, measurableCount: 6 },
      }),
    );
    expect(dropped.ok).toBe(false);
    expect(evalCodes(dropped)).toContain('H1.missing-member');
    expect(evalCodes(dropped)).toContain('H1.member-count-mismatch');
    expect(dropped.metrics.memberCount).toBe(7);
    expect(dropped.metrics.presentCount).toBe(6);
    expect(dropped.metrics.complete).toBe(false);

    const extraPlacement = evaluateOracleScene(
      scene('x08-extra', g3.entities, { ...clonePlacements(g3.placements), ghost: p(1, 1, 2, 2, 9) }, {
        expectedIds: roster,
      }),
    );
    expect(evalCodes(extraPlacement)).toContain('H1.extra-member');
  });
});

describe('X09 simulated DOM transform, state, account and hit audit (not browser tests)', () => {
  const frontImage = paintFull('front-v2', 10, 10, [[3, 3, 7, 7, 0]]);
  const backImage = makeImage('back-v2', 10, 10);
  const front = ent('front', 'top', 'upper', frontImage, natH(10));
  const back = ent('outer-back', 'outer', 'upper', backImage, natH(10));
  const frontPlacement = p(50, 30, 7, 7, 2, { rot: 12 });
  const backPlacement = p(50, 30, 7, 7, 1, { rot: 12 });
  const pointerCenter = { x: 53.5, y: 33.5 };
  const account = { id: 'acct-b', allowedImageKeys: ['front-v2', 'back-v2'] };
  const goodLayers = (): DomMockLayer[] => [
    makeDomLayer(back, backPlacement, { accountId: 'acct-b' }),
    makeDomLayer(front, frontPlacement, { accountId: 'acct-b' }),
  ];
  const sample = (layers: DomMockLayer[], observedHitId: string | null, allowed = account.allowedImageKeys): DomAuditSample => ({
    pointer: pointerCenter,
    observedHitId,
    account: { id: 'acct-b', allowedImageKeys: allowed },
    layers,
  });

  it('accepts correct DOM transform, current account state, and hit through a front transparent hole', () => {
    const good = auditDomContract(sample(goodLayers(), 'outer-back'));
    expect(good).toEqual([]);
  });

  it('rejects CSS scaling by the original image size instead of the logical contain frame', () => {
    const layers = goodLayers().map((layer) =>
      layer.id === 'front'
        ? {
            ...layer,
            dom: {
              ...layer.dom,
              boxWidth: frontImage.width,
              boxHeight: frontImage.height,
              matrix: domMatrixFor(frontPlacement, frontImage.width, frontImage.height),
            },
          }
        : layer,
    );
    const violations = auditDomContract(sample(layers, 'outer-back'));
    const codes = codesOf(violations);
    expect(codes).toContain('H6.dom-box-mismatch');
    expect(codes).toContain('H6.dom-transform-mismatch');
    expect(codes).not.toContain('H6.hit-mismatch');
  });

  it('rejects a swapped primary image still using the old natural frame/box, and accepts the recomputed frame', () => {
    const newFrontImage = makeImage('front-v3', 8, 12);
    const newFront = ent('front', 'top', 'upper', newFrontImage, natH(10));
    const allowed = ['front-v3', 'back-v2'];
    const currentLayers: DomMockLayer[] = [
      makeDomLayer(back, backPlacement, { accountId: 'acct-b', imageKey: 'back-v2' }),
      makeDomLayer(newFront, frontPlacement, { accountId: 'acct-b', imageKey: 'front-v3' }),
    ];
    expect(auditDomContract(sample(currentLayers, 'front', allowed))).toEqual([]);
    const staleLayers = currentLayers.map((layer) =>
      layer.id === 'front'
        ? {
            ...layer,
            dom: {
              ...layer.dom,
              boxWidth: 7,
              boxHeight: 7, // old 1:1 image contain box; new image is 8x12
              naturalWidth: 10,
              naturalHeight: 10,
              matrix: domMatrixFor(frontPlacement, 7, 7),
            },
          }
        : layer,
    );
    const staleViolations = auditDomContract(sample(staleLayers, 'front', allowed));
    const codes = codesOf(staleViolations);
    expect(codes).toContain('H6.dom-stale-frame');
    expect(codes).toContain('H6.dom-box-mismatch');
    expect(codes).toContain('H6.dom-transform-mismatch');
  });

  it('rejects a centre hotspot that hits a transparent hole instead of the lower layer', () => {
    const violations = auditDomContract(sample(goodLayers(), 'front'));
    const codes = codesOf(violations);
    expect(codes).toContain('H6.hit-mismatch');
    expect(codes).toContain('H6.hit-transparent-hole');
    const mismatch = violations.find((v) => v.code === 'H6.hit-mismatch');
    expect(mismatch?.data?.expected).toBe('outer-back');
    expect(mismatch?.data?.observed).toBe('front');
  });

  it('rejects stale images left from the previous account after an account switch', () => {
    const oldFrontImage: OracleAlphaImage = { ...frontImage, key: 'front-v1' };
    const oldFront = ent('front', 'top', 'upper', oldFrontImage, natH(10));
    const layers = [
      makeDomLayer(back, backPlacement, { accountId: 'acct-b' }),
      makeDomLayer(oldFront, frontPlacement, { accountId: 'acct-a', imageKey: 'front-v1' }),
    ];
    const violations = auditDomContract(sample(layers, 'outer-back'));
    const codes = codesOf(violations);
    expect(codes).toContain('H6.account-stale-image');
    const reasons = violations
      .filter((v) => v.code === 'H6.account-stale-image')
      .map((v) => v.data?.reason)
      .sort();
    expect(reasons).toEqual(['account-id', 'not-owned']);
  });

  it('skips missing-image transparent buttons in hit testing and rejects claiming their hit', () => {
    const missingFront = ent('front', 'top', 'upper', null, natH(10));
    const currentBack = ent('outer-back', 'outer', 'upper', makeImage('back-v4', 10, 10), natH(10));
    const layers = [
      makeDomLayer(currentBack, backPlacement, { accountId: 'acct-b', imageKey: 'back-v4' }),
      makeDomLayer(missingFront, frontPlacement, { accountId: 'acct-b' }),
    ];
    const allowed = ['back-v4'];
    expect(auditDomContract(sample(layers, 'outer-back', allowed))).toEqual([]);
    const bad = auditDomContract(sample(layers, 'front', allowed));
    const codes = codesOf(bad);
    expect(codes).toContain('H6.hit-mismatch');
    expect(codes).toContain('H6.hit-missing-image');
  });
});

describe('independent acceptance arithmetic', () => {
  it('subtracts a shared patch only once and rejects disjoint cover of 45%', () => {
    const under = ent('under', 'outer', 'upper', makeImage('under', 10, 10), natH(10));
    const a = ent('a', 'top', 'upper', makeImage('a', 5, 5), natH(5));
    const b = ent('b', 'top', 'upper', makeImage('b', 4, 5), natH(5));
    const test = (offset: number) => evaluateOracleScene(scene('union', [under, a, b], {
      under: p(25, 25, 10, 10, 1), a: p(25, 25, 5, 5, 2), b: p(25 + offset, 25, 4, 5, 3),
    }));
    expect(test(3).metrics.items.under!.visibility).toBe(.65);
    expect(test(5).metrics.items.under!.visibility).toBe(.55);
    expect(evalCodes(test(5))).toContain('H4.main-visibility');
  });
});
