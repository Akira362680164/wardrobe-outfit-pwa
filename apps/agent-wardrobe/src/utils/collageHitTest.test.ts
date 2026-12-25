import { describe, expect, it } from 'vitest';
import {
  findCenterFallbackHit,
  invertLinearMatrix,
  parseTransformLinear,
  pointerToLocalDelta,
  resolveCollageHit,
  sourcePixelForContain,
  type CollageHitLayer,
  type LinearMatrix,
  type Point,
} from './collageHitTest';

function makeLayer(
  index: number,
  zIndex: number,
  overrides: Partial<CollageHitLayer> = {},
): CollageHitLayer {
  return {
    index,
    zIndex,
    center: { x: 100, y: 100 },
    matrix: { a: 1, b: 0, c: 0, d: 1 },
    boxWidth: 100,
    boxHeight: 100,
    naturalWidth: 100,
    naturalHeight: 100,
    hasImage: true,
    ...overrides,
  };
}

describe('collage hit-test geometry helpers', () => {
  it('parses transform matrices and inverts linear transforms', () => {
    expect(parseTransformLinear('none')).toEqual({ a: 1, b: 0, c: 0, d: 1 });
    expect(parseTransformLinear(null)).toEqual({ a: 1, b: 0, c: 0, d: 1 });
    expect(parseTransformLinear('matrix(0.5, 0.1, -0.2, 0.8, 12, 34)')).toEqual({
      a: 0.5,
      b: 0.1,
      c: -0.2,
      d: 0.8,
    });
    expect(
      parseTransformLinear(
        'matrix3d(0.5, 0.1, 0, 0, -0.2, 0.8, 0, 0, 0, 0, 1, 0, 12, 34, 0, 1)',
      ),
    ).toEqual({ a: 0.5, b: 0.1, c: -0.2, d: 0.8 });
    expect(parseTransformLinear('translate(10px, 20px)')).toEqual({ a: 1, b: 0, c: 0, d: 1 });

    const rotate90 = parseTransformLinear('matrix(0, 1, -1, 0, 0, 0)');
    const inverse = invertLinearMatrix(rotate90);
    expect(inverse).not.toBeNull();
    expect(pointerToLocalDelta({ x: 130, y: 100 }, { x: 100, y: 100 }, inverse!)).toEqual({
      x: 0,
      y: -30,
    });
    expect(invertLinearMatrix({ a: 0, b: 0, c: 0, d: 0 })).toBeNull();
  });

  it('maps contain coordinates and rejects transparent letterbox bands', () => {
    expect(sourcePixelForContain(0, 0, 100, 100, 100, 100)).toEqual({ x: 50, y: 50 });
    expect(sourcePixelForContain(-50, -50, 100, 100, 100, 100)).toEqual({ x: 0, y: 0 });
    expect(sourcePixelForContain(50, 0, 100, 100, 100, 100)).toBeNull();

    // 200x100 盒内 contain 100x100 图像，左右各留 50px 透明带
    expect(sourcePixelForContain(-60, 0, 200, 100, 100, 100)).toBeNull();
    expect(sourcePixelForContain(-30, 0, 200, 100, 100, 100)).toEqual({ x: 20, y: 50 });
    expect(sourcePixelForContain(0, 0, 200, 100, 100, 100)).toEqual({ x: 50, y: 50 });
  });
});

describe('resolveCollageHit pixel selection', () => {
  it('passes through a transparent corner to the visible back layer', () => {
    const front = makeLayer(1, 2);
    const back = makeLayer(0, 1);
    const calls: string[] = [];
    const result = resolveCollageHit(
      { x: 55, y: 55 },
      [back, front],
      (layer, source) => {
        calls.push(`${layer.index}:${source.x},${source.y}`);
        if (layer.index === 1) return source.x === 5 && source.y === 5 ? 0 : 255;
        return 255;
      },
    );
    expect(calls).toEqual(['1:5,5', '0:5,5']);
    expect(result).toEqual({ index: 0, via: 'pixel' });
  });

  it('selects the topmost opaque image under the pointer and respects overlap', () => {
    const back = makeLayer(0, 1);
    const front = makeLayer(1, 2);
    const seen: number[] = [];
    const result = resolveCollageHit({ x: 100, y: 100 }, [back, front], (layer) => {
      seen.push(layer.index);
      return 255;
    });
    expect(seen).toEqual([1]);
    expect(result).toEqual({ index: 1, via: 'pixel' });
  });

  it('accounts for rotation and hover scale via the inverse transform', () => {
    const rotate90: LinearMatrix = { a: 0, b: 1, c: -1, d: 0 };
    const rotated = makeLayer(2, 1, { matrix: rotate90, center: { x: 200, y: 200 } });
    let rotatedSource: Point | null = null;
    const rotatedHit = resolveCollageHit({ x: 230, y: 200 }, [rotated], (_layer, source) => {
      rotatedSource = source;
      return 255;
    });
    expect(rotatedSource).toEqual({ x: 50, y: 20 });
    expect(rotatedHit).toEqual({ index: 2, via: 'pixel' });

    const scaled = makeLayer(3, 1, { matrix: { a: 2, b: 0, c: 0, d: 2 } });
    let scaledSource: Point | null = null;
    const scaledHit = resolveCollageHit({ x: 130, y: 100 }, [scaled], (_layer, source) => {
      scaledSource = source;
      return 255;
    });
    expect(scaledSource).toEqual({ x: 65, y: 50 });
    expect(scaledHit).toEqual({ index: 3, via: 'pixel' });
  });

  it('falls back to the effective image rect when pixel alpha is unreadable', () => {
    const crossOrigin = makeLayer(4, 1);
    let calls = 0;
    const result = resolveCollageHit({ x: 100, y: 100 }, [crossOrigin], () => {
      calls += 1;
      return null;
    });
    expect(calls).toBe(1);
    expect(result).toEqual({ index: 4, via: 'pixel' });

    let letterboxCalls = 0;
    const letterboxed = makeLayer(5, 1, {
      boxWidth: 200,
      boxHeight: 100,
      naturalWidth: 100,
      naturalHeight: 100,
    });
    const missed = resolveCollageHit({ x: 40, y: 100 }, [letterboxed], () => {
      letterboxCalls += 1;
      return null;
    });
    expect(letterboxCalls).toBe(0);
    expect(missed).toBeNull();
  });
});

describe('center hot-zone fallback', () => {
  it('uses a 44px central zone only after all pixels miss', () => {
    const layer = makeLayer(6, 1);
    expect(resolveCollageHit({ x: 120, y: 100 }, [layer], () => 0)).toEqual({
      index: 6,
      via: 'center',
    });
    expect(resolveCollageHit({ x: 123, y: 100 }, [layer], () => 0)).toBeNull();
    expect(resolveCollageHit({ x: 100, y: 123 }, [layer], () => 0)).toBeNull();
    expect(findCenterFallbackHit({ x: 100, y: 78 }, [layer])).toEqual({
      index: 6,
      via: 'center',
    });
    expect(findCenterFallbackHit({ x: 100, y: 77 }, [layer])).toBeNull();
  });

  it('supports missing-image items and rotated/scaled layers in the center fallback', () => {
    const missing = makeLayer(7, 3, { hasImage: false, naturalWidth: 0, naturalHeight: 0 });
    expect(resolveCollageHit({ x: 100, y: 100 }, [missing], () => 255)).toEqual({
      index: 7,
      via: 'center',
    });

    const rotated = makeLayer(8, 1, {
      matrix: { a: 0, b: 1, c: -1, d: 0 },
      center: { x: 100, y: 100 },
    });
    expect(resolveCollageHit({ x: 100, y: 120 }, [rotated], () => 0)).toEqual({
      index: 8,
      via: 'center',
    });
    expect(resolveCollageHit({ x: 100, y: 140 }, [rotated], () => 0)).toBeNull();

    const scaled = makeLayer(9, 1, { matrix: { a: 2, b: 0, c: 0, d: 2 } });
    expect(resolveCollageHit({ x: 140, y: 100 }, [scaled], () => 0)).toEqual({
      index: 9,
      via: 'center',
    });
    expect(resolveCollageHit({ x: 146, y: 100 }, [scaled], () => 0)).toBeNull();
  });
});
