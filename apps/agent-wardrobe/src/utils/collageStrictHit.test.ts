import { describe, expect, it } from 'vitest';
import {
  invertLinearMatrix,
  parseTransformLinear,
  pointerToLocalDelta,
  resolveCollageHit,
  resolveStrictCollageHit,
  sourcePixelForContain,
  type CollageHitLayer,
  type LinearMatrix,
  type PixelPoint,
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

describe('resolveStrictCollageHit pixel selection', () => {
  it('hits the topmost opaque pixel and enforces the alpha > 8 threshold', () => {
    const back = makeLayer(0, 1);
    const front = makeLayer(1, 2);
    const calls: string[] = [];
    const result = resolveStrictCollageHit({ x: 100, y: 100 }, [back, front], (layer, source) => {
      calls.push(`${layer.index}:${source.x},${source.y}`);
      return 255;
    });
    expect(calls).toEqual(['1:50,50']);
    expect(result).toEqual({ index: 1, via: 'pixel' });

    const single = makeLayer(2, 1);
    expect(resolveStrictCollageHit({ x: 100, y: 100 }, [single], () => 8)).toBeNull();
    expect(resolveStrictCollageHit({ x: 100, y: 100 }, [single], () => 9)).toEqual({
      index: 2,
      via: 'pixel',
    });
  });

  it('passes through transparent holes to the back layer and misses blank areas', () => {
    const back = makeLayer(0, 1);
    const front = makeLayer(1, 2);
    const calls: string[] = [];
    const hole = resolveStrictCollageHit({ x: 55, y: 55 }, [back, front], (layer, source) => {
      calls.push(`${layer.index}:${source.x},${source.y}`);
      return layer.index === 1 ? 0 : 255;
    });
    expect(calls).toEqual(['1:5,5', '0:5,5']);
    expect(hole).toEqual({ index: 0, via: 'pixel' });

    // Alpha 8 on the front layer still counts as transparent for hit testing.
    const faint = resolveStrictCollageHit({ x: 100, y: 100 }, [back, front], (layer) =>
      layer.index === 1 ? 8 : 255,
    );
    expect(faint).toEqual({ index: 0, via: 'pixel' });

    const blank = resolveStrictCollageHit({ x: 100, y: 100 }, [back, front], () => 0);
    expect(blank).toBeNull();
  });

  it('never falls back to a center hot zone and skips layers without an image', () => {
    const transparentCenter = makeLayer(4, 1);
    expect(resolveStrictCollageHit({ x: 100, y: 100 }, [transparentCenter], () => 0)).toBeNull();
    expect(resolveStrictCollageHit({ x: 109, y: 100 }, [transparentCenter], () => 0)).toBeNull();

    const missing = makeLayer(5, 9, { hasImage: false, naturalWidth: 0, naturalHeight: 0 });
    expect(resolveStrictCollageHit({ x: 100, y: 100 }, [missing], () => 255)).toBeNull();
    expect(
      resolveStrictCollageHit({ x: 100, y: 100 }, [transparentCenter, missing], (layer) =>
        layer.index === 4 ? 255 : 0,
      ),
    ).toEqual({ index: 4, via: 'pixel' });
  });

  it('orders by highest z-index and by DOM paint order for equal z', () => {
    const lowerZ = makeLayer(0, 5);
    const higherZ = makeLayer(1, 6);
    const seen: number[] = [];
    expect(
      resolveStrictCollageHit({ x: 100, y: 100 }, [higherZ, lowerZ], (layer) => {
        seen.push(layer.index);
        return 255;
      }),
    ).toEqual({ index: 1, via: 'pixel' });
    expect(seen).toEqual([1]);

    const domFirst = makeLayer(2, 3);
    const domSecond = makeLayer(3, 3);
    expect(
      resolveStrictCollageHit({ x: 100, y: 100 }, [domFirst, domSecond], () => 255),
    ).toEqual({ index: 3, via: 'pixel' });

    const order: number[] = [];
    const throughTop = resolveStrictCollageHit({ x: 100, y: 100 }, [domFirst, domSecond], (layer) => {
      order.push(layer.index);
      return layer.index === 3 ? 0 : 255;
    });
    expect(order).toEqual([3, 2]);
    expect(throughTop).toEqual({ index: 2, via: 'pixel' });
  });

  it('maps floating pointer/CSS coordinates through rotation and scale matrices', () => {
    const rotate90: LinearMatrix = { a: 0, b: 1, c: -1, d: 0 };
    const rotated = makeLayer(2, 1, { matrix: rotate90, center: { x: 200.5, y: 150.25 } });
    let rotatedSource: PixelPoint | null = null;
    const rotatedHit = resolveStrictCollageHit(
      { x: 230.75, y: 150.25 },
      [rotated],
      (_layer, source) => {
        rotatedSource = source;
        return 255;
      },
    );
    expect(rotatedSource).toEqual({ x: 50, y: 19 });
    expect(rotatedHit).toEqual({ index: 2, via: 'pixel' });

    const scaled = makeLayer(3, 1, {
      matrix: { a: 2, b: 0, c: 0, d: 2 },
      center: { x: 99.5, y: 100.25 },
      boxWidth: 128,
      boxHeight: 128,
      naturalWidth: 128,
      naturalHeight: 128,
    });
    let scaledSource: PixelPoint | null = null;
    const scaledHit = resolveStrictCollageHit(
      { x: 130.5, y: 100.25 },
      [scaled],
      (_layer, source) => {
        scaledSource = source;
        return 255;
      },
    );
    // dx = 31 -> local x = 15.5 -> px = 79.5, py = 64 in a 128px contain box.
    expect(scaledSource).toEqual({ x: 79, y: 64 });
    expect(scaledHit).toEqual({ index: 3, via: 'pixel' });
  });

  it('rejects non-finite pointers and singular transforms without false hits', () => {
    const layer = makeLayer(0, 1);
    expect(resolveStrictCollageHit({ x: Number.NaN, y: 100 }, [layer], () => 255)).toBeNull();
    expect(resolveStrictCollageHit({ x: 100, y: Number.POSITIVE_INFINITY }, [layer], () => 255)).toBeNull();
    const collapsed = makeLayer(1, 1, { matrix: { a: 0, b: 0, c: 0, d: 0 } });
    expect(resolveStrictCollageHit({ x: 100, y: 100 }, [collapsed], () => 255)).toBeNull();
  });

  it('blocks clicks through a covering front layer whose pixels are unreadable', () => {
    const back = makeLayer(0, 1);
    const front = makeLayer(1, 2);
    const calls: number[] = [];
    const result = resolveStrictCollageHit({ x: 100, y: 100 }, [back, front], (layer) => {
      calls.push(layer.index);
      return layer.index === 1 ? null : 255;
    });
    expect(calls).toEqual([1]);
    expect(result).toBeNull();

    const throwing = resolveStrictCollageHit({ x: 100, y: 100 }, [back, front], (layer) => {
      if (layer.index === 1) throw new Error('synthetic tainted canvas');
      return 255;
    });
    expect(throwing).toBeNull();
  });

  it('still reaches the back layer outside the drawn area of an unreadable front layer', () => {
    const wideBack = makeLayer(0, 1, {
      boxWidth: 300,
      boxHeight: 100,
      naturalWidth: 300,
      naturalHeight: 100,
    });
    // Front box is wider than its contained 100x100 image: x=40 falls in the
    // transparent letterbox band, so the front layer does not cover the point.
    const letterboxedFront = makeLayer(1, 2, {
      boxWidth: 200,
      boxHeight: 100,
      naturalWidth: 100,
      naturalHeight: 100,
    });
    const edgeCalls: number[] = [];
    const edge = resolveStrictCollageHit({ x: 40, y: 100 }, [wideBack, letterboxedFront], (layer) => {
      edgeCalls.push(layer.index);
      return layer.index === 1 ? null : 255;
    });
    expect(edgeCalls).toEqual([0]);
    expect(edge).toEqual({ index: 0, via: 'pixel' });

    // Inside the drawn image area the unreadable front layer still blocks.
    const blocked = resolveStrictCollageHit({ x: 100, y: 100 }, [wideBack, letterboxedFront], (layer) =>
      layer.index === 1 ? null : 255,
    );
    expect(blocked).toBeNull();
  });
});

describe('legacy hit-test interface stays intact', () => {
  it('keeps matrix parsing, inversion, contain mapping and the old resolveCollageHit behavior', () => {
    expect(parseTransformLinear('matrix(0.5, 0.1, -0.2, 0.8, 12, 34)')).toEqual({
      a: 0.5,
      b: 0.1,
      c: -0.2,
      d: 0.8,
    });
    const rotate90 = parseTransformLinear('matrix(0, 1, -1, 0, 0, 0)');
    const inverse = invertLinearMatrix(rotate90);
    expect(inverse).not.toBeNull();
    expect(pointerToLocalDelta({ x: 130, y: 100 }, { x: 100, y: 100 }, inverse!)).toEqual({
      x: 0,
      y: -30,
    });
    expect(sourcePixelForContain(-30, 0, 200, 100, 100, 100)).toEqual({ x: 20, y: 50 });
    expect(sourcePixelForContain(-60, 0, 200, 100, 100, 100)).toBeNull();

    const layer = makeLayer(6, 1);
    expect(resolveCollageHit({ x: 120, y: 100 }, [layer], () => 0)).toEqual({
      index: 6,
      via: 'center',
    });
    expect(resolveCollageHit({ x: 123, y: 100 }, [layer], () => 0)).toBeNull();
    const unreadable = makeLayer(4, 1);
    expect(resolveCollageHit({ x: 100, y: 100 }, [unreadable], () => null)).toEqual({
      index: 4,
      via: 'pixel',
    });
  });
});
