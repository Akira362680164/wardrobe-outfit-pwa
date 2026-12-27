import type { ImageForegroundBox } from '../contract';
import type { AlphaMask } from './collageAlpha';
import { fitBagBodyBoxFromOccupancy } from './bagLayout';

type Quality = 'ok' | 'empty' | 'opaque' | 'translucent' | 'unreadable' | 'oversized';
export interface CollageVariant {
  width: number;
  height: number;
  quality: Quality;
  foregroundBox?: ImageForegroundBox;
  bodyBox?: ImageForegroundBox;
  mask?: AlphaMask & { box: ImageForegroundBox };
}

const MAX_SIDE = 4096;
const MAX_PIXELS = 4_000_000;
const STRIPE_PIXELS = 524_288;
const F = 8;
const M = 80;

/**
 * Mask coordinates are relative to the actual cutout. Whole-image sampling
 * loses sleeves and even makes two identical cutouts produce different
 * layouts just because one thumbnail has more transparent padding.
 */
function solidMask(filled: (i: number) => boolean, width: number, box: ImageForegroundBox,
  left: number, top: number, w: number, h: number) {
  const size = 64;
  const data = new Uint8Array(size * size);
  // Inverse sampling also handles source thumbnails smaller than a mask.
  // Four samples avoid turning every touched boundary cell into a solid.
  const samples = (i: number, span: number) => Math.floor((i + .5) * span / (size * 2));
  for (let y = 0; y < size; y++) {
    const a = (top + samples(y * 2, h)) * width + left;
    const b = (top + samples(y * 2 + 1, h)) * width + left;
    for (let x = 0; x < size; x++) {
      const l = samples(x * 2, w);
      const r = samples(x * 2 + 1, w);
      const sum = Number(filled(a + l)) + Number(filled(b + l))
        + Number(filled(a + r)) + Number(filled(b + r));
      if (sum >= 2) data[y * size + x] = 1;
    }
  }
  return { size, data, box };
}

export function analyzeCollageAlpha(alpha: Uint8Array, width: number, height: number, bag: boolean): CollageVariant {
  const base = { width, height };
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      alpha.length !== width * height) return { ...base, quality: 'unreadable' };
  let x0 = width, x1 = 0, y0 = height, y1 = 0, count = 0, solids = 0;
  const rows = bag ? new Array<number>(height).fill(0) : null;
  const columns = bag ? new Array<number>(width).fill(0) : null;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const a = alpha[i];
      if (a <= F) continue;
      count++;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      y1 = y + 1;
      if (a < M) continue;
      solids++;
      if (rows && columns) { rows[y]++; columns[x]++; }
    }
  }
  return finalizeAlpha(width, height, x0, x1, y0, y1, count, solids, rows, columns, i => alpha[i] >= M);
}

function finalizeAlpha(
  width: number, height: number, x0: number, x1: number, y0: number, y1: number,
  count: number, solids: number, rows: number[] | null, columns: number[] | null,
  filled: (i: number) => boolean,
): CollageVariant {
  const base = { width, height };
  if (!count) return { ...base, quality: 'empty' };
  const w = x1 - x0, h = y1 - y0;
  const foregroundBox = { x: x0 / width, y: y0 / height, w: w / width, h: h / height, fillRatio: count / (width * height) };
  if (solids === width * height) return { ...base, quality: 'opaque', foregroundBox };
  if (!solids) return { ...base, quality: 'translucent', foregroundBox };
  const mask = solidMask(filled, width, foregroundBox, x0, y0, w, h);
  const result: CollageVariant = { ...base, quality: 'ok', foregroundBox, mask };
  if (!mask.data.some(Boolean)) {
    return { ...base, quality: 'translucent', foregroundBox };
  }
  if (rows && columns) {
    const occupancy = { rows: rows.map(v => v / w), columns: columns.map(v => v / h) };
    const primary = fitBagBodyBoxFromOccupancy(occupancy, foregroundBox);
    // A long, thin loop can make a wide purse occupy less than a third
    // of the full height. Admit a shorter run only when it is a broad,
    // dense body at the bottom and the entire region above is sparse.
    const body = primary ?? fitBagBodyBoxFromOccupancy(occupancy, foregroundBox, {
      minRunFraction: .2, denseThreshold: .19,
    });
    if (body) {
      const l = Math.round(body.x * width), t = Math.round(body.y * height);
      const r = Math.round((body.x + body.w) * width), b = Math.round((body.y + body.h) * height);
      if (!primary) {
        if (r - l < .60 * w || b - t >= .34 * h || t - y0 < .5 * h ||
            y1 - b > .08 * h || b - t < 6) return result;
        let sparse = 0;
        for (let y = y0; y < t; y++) if (rows[y]! <= .2 * w) sparse++;
        if (sparse < .9 * (t - y0)) return result;
      }
      let area = 0;
      // Dense columns omit the flared edges of trapezoidal totes. Only extend
      // across continuous, bilaterally supported rows, never a detached strap.
      const flares: number[] = [];
      const span = r - l;
      for (let y = t; y < b; y++) {
        const start = y * width;
        let count = 0;
        for (let x = l; x < r; x++) if (filled(start + x)) count++;
        area += count;
        if (count !== span) continue;
        let extra = 0;
        while (l - extra > x0 && r + extra < x1 &&
          filled(start + l - extra - 1) && filled(start + r + extra)) extra++;
        if (extra >= .01 * span && extra <= .09 * span) flares.push(extra);
      }
      // Two almost equal disconnected bodies cannot establish which is the bag.
      if (!primary && (area < .68 * solids || area < .68 * span * (b - t))) return result;
      if (area >= .55 * solids) {
        const support = Math.max(3, Math.ceil((b - t) * .05));
        const extra = flares.length >= support ? flares.sort((a, b) => b - a)[support - 1] : 0;
        result.bodyBox = extra ? { ...body, x: (l - extra) / width, w: (span + 2 * extra) / width } : body;
      }
    }
  }
  return result;
}

/** Read only the already displayed, browser-oriented variant. No other fetch. */
export function readCollageVariant(image: HTMLImageElement, bag: boolean): CollageVariant {
  const width = image.naturalWidth, height = image.naturalHeight;
  const fallback: CollageVariant = { width, height, quality: 'unreadable' };
  if (!width || !height) return fallback;
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS)
    return { width, height, quality: 'oversized' };
  let canvas: HTMLCanvasElement | undefined;
  try {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.min(height, Math.floor(STRIPE_PIXELS / width));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallback;
    // Keep at most 4 MB of alpha and a 2 MB RGBA stripe, plus the canvas.
    const alpha = new Uint8Array(width * height);
    for (let y = 0; y < height; y += canvas.height) {
      const h = Math.min(canvas.height, height - y);
      ctx.clearRect(0, 0, width, h);
      ctx.drawImage(image, 0, -y);
      const { data } = ctx.getImageData(0, 0, width, h);
      for (let p = 3, i = width * y; p < data.length; p += 4) alpha[i++] = data[p];
    }
    return analyzeCollageAlpha(alpha, width, height, bag);
  } catch {
    return fallback;
  } finally {
    if (canvas) canvas.width = canvas.height = 1;
  }
}

/**
 * Larger decoded variants use bounded tiles and one bit per source pixel.
 * Keep >8 edges in the exact bounds (including a single strap pixel). Only
 * >=80 pixels enter the bitset. This uses the very same mask sampler and
 * body estimator as the small synchronous path, without refetching bytes.
 */
export async function readTiledCollageVariant(
  image: HTMLImageElement, bag: boolean, active: () => boolean,
): Promise<CollageVariant | null> {
  if (!active()) return null;
  const width = image.naturalWidth, height = image.naturalHeight;
  const pixels = width * height;
  if (width <= MAX_SIDE && height <= MAX_SIDE && pixels <= STRIPE_PIXELS) {
    return readCollageVariant(image, bag);
  }
  if (!width || !height || width > 2 * MAX_SIDE || height > 2 * MAX_SIDE || pixels > 4 * MAX_PIXELS) {
    return { width, height, quality: 'oversized' };
  }
  let canvas: HTMLCanvasElement | undefined;
  const fallback: CollageVariant = { width, height, quality: 'unreadable' };
  try {
    canvas = document.createElement('canvas');
    const tw = canvas.width = Math.min(width, MAX_SIDE);
    const th = canvas.height = Math.min(MAX_SIDE, height, Math.max(1, Math.floor(131072 / tw)));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallback;
    const solidsAt = new Uint8Array(Math.ceil(pixels / 8));
    let x0 = width, x1 = 0, y0 = height, y1 = 0, count = 0, solids = 0;
    const rows = bag ? new Array<number>(height).fill(0) : null;
    const columns = bag ? new Array<number>(width).fill(0) : null;
    let started = performance.now();
    for (let top = 0; top < height; top += th) {
      for (let left = 0; left < width; left += tw) {
        if (!active()) return null;
        const w = Math.min(tw, width - left), h = Math.min(th, height - top);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(image, left, top, w, h, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        for (let y = top, j = 3; y < top + h; y++) {
          for (let x = left, i = y * width + left; x < left + w; x++, i++, j += 4) {
            const a = data[j];
            if (a <= F) continue;
            count++;
            if (x < x0) x0 = x;
            if (x >= x1) x1 = x + 1;
            if (y < y0) y0 = y;
            if (y >= y1) y1 = y + 1;
            if (a < M) continue;
            solids++;
            solidsAt[i >> 3] |= 1 << (i & 7);
            if (rows && columns) { rows[y]++; columns[x]++; }
          }
        }
        if (performance.now() - started >= 4) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          started = performance.now();
        }
      }
    }
    if (!active()) return null;
    return finalizeAlpha(width, height, x0, x1, y0, y1, count, solids, rows, columns,
      i => Boolean(solidsAt[i >> 3] & (1 << (i & 7))));
  } catch {
    return fallback;
  } finally {
    if (canvas) canvas.width = canvas.height = 1;
  }
}
