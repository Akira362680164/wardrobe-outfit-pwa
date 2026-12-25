/** A display-only foreground rectangle in the original raster (right/bottom exclusive). */
export interface AlphaBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

// Don't decode another unbounded canvas for an oversized original. Most display
// thumbnails are well under this cap; the fallback always shows the whole file.
const MAX_SCAN_PIXELS = 4_000_000;
const MAX_SCAN_SIDE = 4096;

export function foregroundBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): AlphaBounds | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      rgba.length !== width * height * 4) return null;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      // Even almost-transparent antialiasing, straps and shadows count.
      if (rgba[i] === 0) continue;
      if (x < left) left = x;
      if (x + 1 > right) right = x + 1;
      if (y < top) top = y;
      if (y + 1 > bottom) bottom = y + 1;
    }
  }
  if (right <= left || bottom <= top ||
      (left === 0 && top === 0 && right === width && bottom === height)) return null;
  // One transparent pixel of extra safety, without guessing where a garment ends.
  return {
    left: Math.max(0, left - 1),
    top: Math.max(0, top - 1),
    right: Math.min(width, right + 1),
    bottom: Math.min(height, bottom + 1),
  };
}

export function readForegroundBounds(img: HTMLImageElement): AlphaBounds | null {
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height || width > MAX_SCAN_SIDE || height > MAX_SCAN_SIDE ||
      width * height > MAX_SCAN_PIXELS) return null;
  // Use the image already loaded by the page; no duplicate fetch or crossOrigin
  // attribute. Unreadable cross-origin pixels safely fall back to full contain.
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try {
      ctx.drawImage(img, 0, 0);
      return foregroundBounds(ctx.getImageData(0, 0, width, height).data, width, height);
    } finally {
      // Release the bounded pixel buffer promptly when scrolling a long wardrobe.
      canvas.width = canvas.height = 1;
    }
  } catch {
    return null;
  }
}

export type SubjectFitVariables = {
  '--subject-image-width': string;
  '--subject-center-x': string;
  '--subject-center-y': string;
};

/** Fit the verified foreground to the measured safe canvas. Do not require
 * CSS container query units, which some embedded browser hosts lack. Bound
 * pathological zoom of a few visible pixels, not normal transparent margins. */
export function subjectFitVariables(
  bounds: AlphaBounds,
  width: number,
  height: number,
  frameWidth: number,
  frameHeight: number,
): SubjectFitVariables | null {
  const { left, top, right, bottom } = bounds;
  if (![width, height, frameWidth, frameHeight, left, top, right, bottom].every(Number.isFinite) ||
      width <= 0 || height <= 0 || frameWidth <= 0 || frameHeight <= 0 ||
      left < 0 || top < 0 || right > width ||
      bottom > height || right <= left || bottom <= top) return null;
  const scale = Math.min(frameWidth / (right - left), frameHeight / (bottom - top),
    4, 16384 / Math.max(width, height));
  return {
    '--subject-image-width': `${width * scale}px`,
    '--subject-center-x': `${-50 * (left + right) / width}%`,
    '--subject-center-y': `${-50 * (top + bottom) / height}%`,
  };
}
