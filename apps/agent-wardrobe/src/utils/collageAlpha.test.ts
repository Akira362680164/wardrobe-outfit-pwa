import { describe, expect, it } from 'vitest';
import {
  alphaMaskFromBox,
  createAlphaMaskFromRgba,
  evaluateLayoutVisibility,
  fullAlphaMask,
  isValidAlphaMask,
  renderGeometryFor,
  resolveItemAlphaMask,
  type AlphaMask,
} from './collageAlpha';

function gridMask(size: number, predicate: (u: number, v: number) => boolean): AlphaMask {
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (predicate((x + 0.5) / size, (y + 0.5) / size)) data[y * size + x] = 1;
    }
  }
  return { size, data };
}

describe('low-resolution alpha masks', () => {
  it('builds normalized masks from RGBA pixels, excludes transparent pixels, and rejects empty images', () => {
    const width = 100;
    const height = 100;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const paint = (x0: number, y0: number, x1: number, y1: number, alpha: number) => {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) rgba[(y * width + x) * 4 + 3] = alpha;
      }
    };
    paint(60, 40, 90, 80, 255); // opaque off-center block
    paint(0, 0, 50, 100, 40); // below default threshold 8? no: 40 > 8, but threshold 80 ignores
    const mask = createAlphaMaskFromRgba(rgba, width, height, 20);
    expect(mask).toBeDefined();
    expect(mask!.size).toBe(20);
    expect(isValidAlphaMask(mask)).toBe(true);
    const cell = (u: number, v: number) => mask!.data[Math.floor(v * 20) * 20 + Math.floor(u * 20)];
    expect(cell(0.1, 0.5)).toBe(1); // alpha 40 still non-transparent at default threshold
    expect(cell(0.7, 0.55)).toBe(1);
    expect(cell(0.75, 0.8)).toBe(0); // transparent below the opaque block
    const highThreshold = createAlphaMaskFromRgba(rgba, width, height, 20, 80);
    expect(highThreshold!.data[Math.floor(0.5 * 20) * 20 + Math.floor(0.1 * 20)]).toBe(0);
    expect(highThreshold!.data[Math.floor(0.55 * 20) * 20 + Math.floor(0.7 * 20)]).toBe(1);
    const empty = new Uint8ClampedArray(width * height * 4);
    expect(createAlphaMaskFromRgba(empty, width, height, 20)).toBeUndefined();
  });

  it('resolves explicit alpha masks, then conservative foreground bbox, then full-frame fallback', () => {
    const explicit = gridMask(16, (u, v) => u > 0.4 && v > 0.4);
    expect(resolveItemAlphaMask({ alphaMask: explicit })).toMatchObject({ source: 'alpha', mask: explicit });
    const bbox = resolveItemAlphaMask({ foregroundBox: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } });
    expect(bbox.source).toBe('bbox');
    const prepared = bbox.mask;
    expect(prepared.data[0]).toBe(0);
    expect(prepared.data[prepared.size * prepared.size - 1]).toBe(1);
    const full = resolveItemAlphaMask({ foregroundBox: { x: 0.9, y: 0, w: 0.5, h: 0.5 } });
    expect(full.source).toBe('full');
    expect(Array.from(full.mask.data).every((v) => v === 1)).toBe(true);
    expect(Array.from(alphaMaskFromBox(undefined, 12).data).every((v) => v === 1)).toBe(true);
    expect(fullAlphaMask(12).data.length).toBe(144);
  });

  it('maps image points through rotation and object-fit contain geometry used by CSS', () => {
    const item = { imageWidth: 200, imageHeight: 100 };
    // 50% x 50% frame on 384x240 = 192x120 px; contain scales 200x100 to 192x96.
    const geometry = renderGeometryFor(item, { x: 25, y: 25, w: 50, h: 50, rot: 90 })!;
    expect(geometry.cx).toBeCloseTo(192, 5);
    expect(geometry.cy).toBeCloseTo(120, 5);
    expect(geometry.dw).toBeCloseTo(192, 5);
    expect(geometry.dh).toBeCloseTo(96, 5);
    // Center maps to frame center; unit point rotation is clockwise on screen.
    const lx = (0.5 - 0.5) * geometry.dw;
    const ly = (0.5 - 0.5) * geometry.dh;
    expect(geometry.cx + geometry.cos * lx - geometry.sin * ly).toBeCloseTo(192, 5);
    expect(geometry.cy + geometry.sin * lx + geometry.cos * ly).toBeCloseTo(120, 5);
    const lx2 = (1 - 0.5) * geometry.dw; // +96 px local x
    expect(geometry.cx + geometry.cos * lx2 - geometry.sin * 0).toBeCloseTo(192, 5);
    expect(geometry.cy + geometry.sin * lx2 + geometry.cos * 0).toBeCloseTo(216, 5);
  });
});

describe('cumulative front-layer alpha occlusion', () => {
  it('counts the union of all front layers instead of pairwise overlap or frame area', () => {
    const full = (size: number) => gridMask(size, () => true);
    const items = [
      { id: 'back', alphaMask: full(24), hasImage: true },
      { id: 'left', alphaMask: full(24), hasImage: true },
      { id: 'right', alphaMask: full(24), hasImage: true },
    ];
    // Each front frame covers slightly more than half of the back frame, so
    // pairwise overlap alone would look below the 60% threshold; union hides all.
    const placements = [
      { x: 0, y: 0, w: 100, h: 100, rot: 0 },
      { x: 0, y: 0, w: 55, h: 100, rot: 0 },
      { x: 45, y: 0, w: 55, h: 100, rot: 0 },
    ];
    const roles = ['outer', 'top', 'top'];
    const result = evaluateLayoutVisibility(items, placements, roles, [1, 2, 3]);
    expect(result.byIndex.get(0)!.visibility).toBeLessThan(0.02);
    expect(result.byIndex.get(1)!.visibility).toBeGreaterThan(0.8);
    expect(result.byIndex.get(2)!.visibility).toBeGreaterThan(0.8);
    // Removing one front layer exposes roughly the other half of the back.
    const partial = evaluateLayoutVisibility(
      items.slice(0, 2),
      [placements[0]!, placements[1]!],
      ['outer', 'top'],
      [1, 2],
    );
    expect(partial.byIndex.get(0)!.visibility).toBeCloseTo(0.45, 1);
  });

  it('uses transparent mask holes and reports clipped pixels outside the board', () => {
    const doughnut = gridMask(20, (u, v) => {
      const dx = u - 0.5;
      const dy = v - 0.5;
      return dx * dx + dy * dy > 0.08;
    });
    const centerHole = gridMask(20, (u, v) => Math.abs(u - 0.5) < 0.18 && Math.abs(v - 0.5) < 0.18);
    const items = [
      { id: 'back', alphaMask: doughnut, hasImage: true },
      { id: 'front', alphaMask: centerHole, hasImage: true },
    ];
    // Both full-frame; front only covers the back's transparent hole.
    const result = evaluateLayoutVisibility(
      items,
      [{ x: 0, y: 0, w: 100, h: 100, rot: 0 }, { x: 0, y: 0, w: 100, h: 100, rot: 0 }],
      ['outer', 'top'],
      [1, 2],
    );
    expect(result.byIndex.get(0)!.visibility).toBeGreaterThan(0.95);
    const clipped = evaluateLayoutVisibility(
      [{ alphaMask: fullAlphaMask(16), hasImage: true }],
      [{ x: 80, y: 0, w: 100, h: 100, rot: 0 }],
      ['outer'],
    );
    expect(clipped.byIndex.get(0)!.clippedCells).toBeGreaterThan(0);
    expect(clipped.clipped).toContain(0);
  });
});
