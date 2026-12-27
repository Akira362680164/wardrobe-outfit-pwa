import { describe, expect, it, vi } from 'vitest';
import type { ImageRef } from '../contract';
import { pickPrimaryImage } from './collageLayout';
import { analyzeCollageAlpha, readCollageVariant, readTiledCollageVariant } from './collageVariant';

function shape(w: number, h: number, sample: (x: number, y: number) => number, bag = false) {
  const alpha = Uint8Array.from({ length: w * h }, (_, i) => sample(i % w, Math.floor(i / w)));
  return analyzeCollageAlpha(alpha, w, h, bag);
}

describe('selected collage variant', () => {
  it('I01 preserves an asymmetric shape through transparent padding and offsets', () => {
    const crop = (x: number, y: number) => x >= 0 && x < 48 && y >= 0 && y < 62 && (y < 23 || x < 19) ? 255 : 0;
    const original = shape(48, 62, crop);
    for (const [width, height, l, t] of [[72, 88, 0, 10], [240, 310, 96, 124], [213, 124, 160, 52]]) {
      const actual = shape(width, height, (x, y) => crop(x - l, y - t));
      expect(actual.mask?.data).toEqual(original.mask?.data);
      expect(actual.mask?.box).toMatchObject({ x: l / width, y: t / height, w: 48 / width, h: 62 / height });
    }
  });

  it('I02 samples the actual decoded dimensions, including thumbnails smaller than a mask', () => {
    const result = shape(8, 5, (x, y) => x < 3 && y > 1 ? 255 : 0);
    expect(result.quality).toBe('ok');
    expect(Array.from(result.mask!.data).every(Boolean)).toBe(true);
    expect(result.foregroundBox?.fillRatio).toBeCloseTo(9 / 40);
  });

  it('I03 preserves first without primary and resolves competing primaries by stable asset key', () => {
    const ref = (assetId: string, isPrimary: boolean): ImageRef => ({
      assetId, isPrimary, thumbUrl: 'thumb', originalUrl: 'original', expiresAt: '',
    });
    const a = ref('a', true), b = ref('b', true);
    const list = [b, a];
    expect(pickPrimaryImage(list)).toBe(a);
    expect(list).toEqual([b, a]);
    expect(pickPrimaryImage([a, b])).toBe(a);
    expect(pickPrimaryImage([ref('b', false), ref('a', false)])?.assetId).toBe('b');
  });

  it('I04 distinguishes background, transparency, unreadable data and large variants', () => {
    expect(shape(32, 32, () => 255).quality).toBe('opaque');
    expect(shape(32, 32, () => 8).quality).toBe('empty');
    expect(shape(32, 32, () => 45).quality).toBe('translucent');
    expect(analyzeCollageAlpha(new Uint8Array(1), 30, 12, false).quality).toBe('unreadable');
    expect(readCollageVariant({ naturalWidth: 4097, naturalHeight: 1 } as HTMLImageElement, false).quality).toBe('oversized');
  });

  it('I05 counts thin tails for bounds and excludes them from the solid obstruction mask', () => {
    const sample = shape(64, 64, (x, y) => x === 0 && y === 0 ? 9 : x < 30 ? 79 : y > 12 ? 80 : 0);
    expect(sample.quality).toBe('ok');
    expect(sample.foregroundBox?.x).toBe(0);
    expect(sample.mask?.data[0]).toBe(0);
    expect(sample.mask?.data[63 * 64 + 60]).toBe(1);
  });

  it('B06 counts a flared base while ignoring a detached shoulder strap', () => {
    const tote = shape(360, 300, (x, y) =>
      (y >= 40 && y < 290 && Math.abs(x - 180) <= 130 + (y - 40) * .12)
      || (x < 4 && y < 225) ? 255 : 0, true);
    expect(tote.foregroundBox?.x).toBe(0);
    expect(tote.bodyBox!.w * 360).toBeGreaterThanOrEqual(316);
    expect(tote.bodyBox!.w * 360).toBeLessThanOrEqual(320);
    expect(tote.bodyBox!.x * 360).toBeGreaterThanOrEqual(20);
  });

  it('B06 keeps one body height when only the handle gets much longer', () => {
    for (const lift of [0, 90, 210]) {
      const top = 70 + lift;
      const bag = shape(260, top + 115, (x, y) => {
        const body = y >= top && y < top + 100 && x >= 20 && x < 240;
        const inset = (y - 10) * 35 / (top - 10);
        const loop = y >= 10 && y < top &&
          (Math.abs(Math.abs(x - 130) - 42 - inset) < 3 || (y < 16 && Math.abs(x - 130) < 44));
        return body || loop ? 255 : 0;
      }, true);
      expect(bag.foregroundBox!.h * bag.height).toBeCloseTo(top + 90);
      expect(bag.bodyBox?.w).toBeCloseTo(220 / bag.width);
      expect(bag.bodyBox?.h).toBeCloseTo(100 / bag.height);
    }
  });

  it('B06 does not promote a second dense island to a long-handle body', () => {
    const ambiguous = shape(200, 400, (x, y) =>
      x >= 20 && x < 180 && ((y >= 5 && y < 105) || (y >= 295 && y < 395)) ? 255 : 0, true);
    expect(ambiguous.bodyBox).toBeUndefined();
  });

  it('B06 keeps the handle in the silhouette without mistaking it for the bag', () => {
    const bag = shape(220, 288, (x, y) => x > 39 && x < 180 && y >= 120 && y < 260
      || x > 102 && x < 110 && y >= 6 && y < 120 ? 255 : 0, true);
    expect(bag.foregroundBox?.h).toBeCloseTo(254 / 288);
    expect(bag.bodyBox?.h).toBeCloseTo(140 / 288);
    expect(bag.bodyBox?.w).toBeCloseTo(140 / 220);
    const split = shape(200, 190, (x, y) => (x < 84 || x >= 116) && y > 10 && y < 170 ? 255 : 0, true);
    expect(split.bodyBox).toBeUndefined();
  });
});

describe('I04 bounded analysis of large decoded variants', () => {
  it('retains the last partial tile, one translucent tail pixel and internal holes', async () => {
    const w = 4211, h = 1003;
    const alpha = new Uint8Array(w * h);
    for (let y = 189; y < 938; y++) {
      for (let x = 3534; x < w - 5; x++) {
        if (y < 260 && x > 3730 && x < 3890) continue;
        alpha[y * w + x] = 80;
      }
    }
    alpha[w * h - 1] = 9;
    const expected = analyzeCollageAlpha(alpha, w, h, true);
    const image = { naturalWidth: w, naturalHeight: h } as HTMLImageElement;
    let sx = 0, sy = 0, calls = 0;
    const canvas = { width: 0, height: 0, getContext: () => ({
      clearRect: () => {},
      drawImage: (_: HTMLImageElement, x: number, y: number) => { sx = x; sy = y; },
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        expect(width * height).toBeLessThanOrEqual(131072);
        calls++;
        const data = new Uint8ClampedArray(4 * width * height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          data[(y * width + x) * 4 + 3] = alpha[(sy + y) * w + sx + x];
        }
        return { data };
      },
    }) };
    vi.stubGlobal('document', { createElement: () => canvas });
    try {
      expect(await readTiledCollageVariant(image, true, () => true)).toEqual(expected);
      expect(calls).toBeGreaterThan(32);
      expect(canvas.width * canvas.height).toBe(1);
      calls = 0;
      expect(await readTiledCollageVariant(image, false, () => calls < 1)).toBeNull();
      expect(calls).toBe(1);
      expect(canvas.width * canvas.height).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it('does not request a canvas beyond the streaming cap or after revocation', async () => {
    const huge = { naturalWidth: 6144, naturalHeight: 6144 } as HTMLImageElement;
    expect((await readTiledCollageVariant(huge, true, () => true))?.quality).toBe('oversized');
    expect(await readTiledCollageVariant(huge, false, () => false)).toBeNull();
  });
});
