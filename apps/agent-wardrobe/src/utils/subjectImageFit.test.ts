import { describe, expect, it } from 'vitest';
import { foregroundBounds, subjectFitVariables } from './subjectImageFit';

const raster = (w: number, h: number, rect: [number, number, number, number], alpha = 255) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = rect[1]; y < rect[3]; y++) for (let x = rect[0]; x < rect[2]; x++) {
    data[(y * w + x) * 4 + 3] = alpha;
  }
  return data;
};

describe('foreground-only image fit', () => {
  it('finds a left-biased transparent subject and preserves an extra safety pixel', () => {
    const b = foregroundBounds(raster(100, 60, [4, 12, 49, 38]), 100, 60)!;
    expect(b).toEqual({ left: 3, top: 11, right: 50, bottom: 39 });
    const v = subjectFitVariables(b, 100, 60, 140, 180)!;
    expect(v['--subject-center-x']).toBe('-26.5%');
    expect(v['--subject-center-y']).toBe(`${-50 * 50 / 60}%`);
    expect(parseFloat(v['--subject-image-width'])).toBeCloseTo(100 * 140 / 47);
  });
  it('fills the safe viewport even for a strongly off-center tiny silhouette; pathological pixel zoom is bounded', () => {
    const off=subjectFitVariables({ left: 25, top: 150, right: 95, bottom: 240 }, 720, 500, 140, 180)!;
    expect(off['--subject-image-width']).toBe('1440px');
    expect(off['--subject-center-x']).toBe(`${-50 * 120 / 720}%`);
    const spec=subjectFitVariables({left:1,top:1,right:2,bottom:2},1000,1000,100,100)!;
    expect(spec['--subject-image-width']).toBe('4000px');
  });
  it('includes even faint antialiased details and never discards nonzero alpha', () => {
    const a = raster(9, 7, [3, 2, 6, 5]);
    a[(5 * 9 + 8) * 4 + 3] = 1;
    expect(foregroundBounds(a, 9, 7)).toEqual({ left: 2, top: 1, right: 9, bottom: 7 });
  });
  it('uses whole-image contain for opaque photographs, fully transparent and invalid inputs', () => {
    expect(foregroundBounds(raster(6, 5, [0, 0, 6, 5]), 6, 5)).toBeNull();
    expect(foregroundBounds(new Uint8ClampedArray(6 * 5 * 4), 6, 5)).toBeNull();
    expect(foregroundBounds(new Uint8ClampedArray(4), 6, 5)).toBeNull();
    expect(subjectFitVariables({ left: -1, top: 0, right: 2, bottom: 2 }, 4, 4, 100, 100)).toBeNull();
    expect(subjectFitVariables({ left: 2, top: 0, right: 2, bottom: 2 }, 4, 4, 100, 100)).toBeNull();
  });
});
