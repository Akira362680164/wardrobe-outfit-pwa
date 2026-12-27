export interface LinearMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface PixelPoint {
  x: number;
  y: number;
}

export interface CollageHitLayer {
  index: number;
  zIndex: number;
  center: Point;
  matrix: LinearMatrix;
  boxWidth: number;
  boxHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  hasImage: boolean;
}

export interface CollageHitResult {
  index: number;
  via: 'pixel' | 'center';
}

export const CENTER_FALLBACK_HALF = 22;
export const ALPHA_HIT_THRESHOLD = 8;

const IDENTITY: LinearMatrix = { a: 1, b: 0, c: 0, d: 1 };

export function parseTransformLinear(transform: string | null | undefined): LinearMatrix {
  if (!transform || transform.trim() === 'none') return { ...IDENTITY };
  const value = transform.trim();
  const open = value.indexOf('(');
  const close = value.lastIndexOf(')');
  if (open === -1 || close <= open) return { ...IDENTITY };
  const numbers = value
    .slice(open + 1, close)
    .split(',')
    .map((part) => Number(part.trim()));
  if (numbers.some((num) => !Number.isFinite(num))) return { ...IDENTITY };

  if (value.startsWith('matrix3d(')) {
    if (numbers.length < 16) return { ...IDENTITY };
    return { a: numbers[0], b: numbers[1], c: numbers[4], d: numbers[5] };
  }
  if (value.startsWith('matrix(')) {
    if (numbers.length < 4) return { ...IDENTITY };
    return { a: numbers[0], b: numbers[1], c: numbers[2], d: numbers[3] };
  }
  return { ...IDENTITY };
}

export function invertLinearMatrix(matrix: LinearMatrix): LinearMatrix | null {
  const det = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;
  return {
    a: matrix.d / det,
    b: -matrix.b / det,
    c: -matrix.c / det,
    d: matrix.a / det,
  };
}

export function pointerToLocalDelta(
  pointer: Point,
  center: Point,
  inverse: LinearMatrix,
): Point {
  const dx = pointer.x - center.x;
  const dy = pointer.y - center.y;
  return {
    x: inverse.a * dx + inverse.c * dy,
    y: inverse.b * dx + inverse.d * dy,
  };
}

/** 按 object-fit: contain 计算源图像素点；落在透明留白或元素外时返回 null。 */
export function sourcePixelForContain(
  localX: number,
  localY: number,
  boxWidth: number,
  boxHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): PixelPoint | null {
  if (boxWidth <= 0 || boxHeight <= 0 || naturalWidth <= 0 || naturalHeight <= 0) return null;
  const px = localX + boxWidth / 2;
  const py = localY + boxHeight / 2;
  if (px < 0 || px >= boxWidth || py < 0 || py >= boxHeight) return null;

  const naturalRatio = naturalWidth / naturalHeight;
  const boxRatio = boxWidth / boxHeight;
  let drawnWidth: number;
  let drawnHeight: number;
  let offsetX: number;
  let offsetY: number;
  if (naturalRatio > boxRatio) {
    drawnWidth = boxWidth;
    drawnHeight = boxWidth / naturalRatio;
    offsetX = 0;
    offsetY = (boxHeight - drawnHeight) / 2;
  } else {
    drawnHeight = boxHeight;
    drawnWidth = boxHeight * naturalRatio;
    offsetX = (boxWidth - drawnWidth) / 2;
    offsetY = 0;
  }
  if (
    px < offsetX ||
    px >= offsetX + drawnWidth ||
    py < offsetY ||
    py >= offsetY + drawnHeight
  ) {
    return null;
  }
  const u = (px - offsetX) / drawnWidth;
  const v = (py - offsetY) / drawnHeight;
  return {
    x: Math.min(naturalWidth - 1, Math.max(0, Math.floor(u * naturalWidth))),
    y: Math.min(naturalHeight - 1, Math.max(0, Math.floor(v * naturalHeight))),
  };
}

function sortLayersDesc<T extends CollageHitLayer>(layers: T[]): T[] {
  return layers
    .map((layer, order) => ({ layer, order }))
    .sort((a, b) => b.layer.zIndex - a.layer.zIndex || b.order - a.order)
    .map((entry) => entry.layer);
}

export function findCenterFallbackHit<T extends CollageHitLayer>(
  pointer: Point,
  layers: T[],
): CollageHitResult | null {
  for (const layer of sortLayersDesc(layers)) {
    const inverse = invertLinearMatrix(layer.matrix);
    if (!inverse) continue;
    const local = pointerToLocalDelta(pointer, layer.center, inverse);
    if (
      Math.abs(local.x) <= CENTER_FALLBACK_HALF &&
      Math.abs(local.y) <= CENTER_FALLBACK_HALF
    ) {
      return { index: layer.index, via: 'center' };
    }
  }
  return null;
}

export function resolveCollageHit<T extends CollageHitLayer>(
  pointer: Point,
  layers: T[],
  alphaAt: (layer: T, source: PixelPoint) => number | null,
): CollageHitResult | null {
  for (const layer of sortLayersDesc(layers)) {
    if (!layer.hasImage) continue;
    const inverse = invertLinearMatrix(layer.matrix);
    if (!inverse) continue;
    const local = pointerToLocalDelta(pointer, layer.center, inverse);
    const source = sourcePixelForContain(
      local.x,
      local.y,
      layer.boxWidth,
      layer.boxHeight,
      layer.naturalWidth,
      layer.naturalHeight,
    );
    if (!source) continue;
    let alpha: number | null;
    try {
      alpha = alphaAt(layer, source);
    } catch {
      alpha = null;
    }
    if (alpha === null) {
      // 跨域图片无法读取像素：在有效图像范围内回退命中，不触发额外请求
      return { index: layer.index, via: 'pixel' };
    }
    if (alpha > ALPHA_HIT_THRESHOLD) {
      return { index: layer.index, via: 'pixel' };
    }
  }
  return findCenterFallbackHit(pointer, layers);
}

/**
 * Strict alpha hit test for the joint collage. Uses the per-frame CSS inverse
 * matrix and contain mapping, checks layers from highest z-index down (DOM
 * paint order breaks equal z ties) and accepts only pixels with alpha > 8.
 * Transparent holes pass through to lower layers; blank areas miss with no
 * center fallback. When a covering front layer's pixels are unreadable the
 * search stops with no hit so the click can never leak to a layer behind it.
 */
export function resolveStrictCollageHit<T extends CollageHitLayer>(
  pointer: Point,
  layers: readonly T[],
  alphaAt: (layer: T, source: PixelPoint) => number | null,
): CollageHitResult | null {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return null;
  for (const layer of sortLayersDesc([...layers])) {
    if (!layer.hasImage) continue;
    const inverse = invertLinearMatrix(layer.matrix);
    if (!inverse) continue;
    const local = pointerToLocalDelta(pointer, layer.center, inverse);
    if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) continue;
    const source = sourcePixelForContain(
      local.x,
      local.y,
      layer.boxWidth,
      layer.boxHeight,
      layer.naturalWidth,
      layer.naturalHeight,
    );
    if (!source) continue;
    let alpha: number | null;
    try {
      alpha = alphaAt(layer, source);
    } catch {
      alpha = null;
    }
    if (alpha === null || !Number.isFinite(alpha)) {
      // Front layer covers this point but its pixels cannot be verified: no hit.
      return null;
    }
    if (alpha > ALPHA_HIT_THRESHOLD) {
      return { index: layer.index, via: 'pixel' };
    }
  }
  return null;
}
