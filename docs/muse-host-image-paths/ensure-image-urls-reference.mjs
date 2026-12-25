/*
 * BEHAVIOR RECONSTRUCTION (not the original Muse source/diff).
 * Use ONLY on the existing Space server's owner-authenticated/read-authorized
 * private cache response, after existing scopes and binding checks. This
 * presentation helper does not implement authorization or fetch image bytes.
 * The existing authenticated image route must still validate the exact tuple
 * and current owner/entity/asset binding every time it serves an image.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOURCES = new Set(['garments', 'outfits', 'wishlist']);
const VARIANTS = ['thumbnail', 'original'];
const own = (r, k) => Object.prototype.hasOwnProperty.call(r, k);
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validId = (v) => typeof v === 'string' && UUID.test(v);
const missing = (v) => v === undefined || v === null || v === '';

export function imageCacheKey(resource, entityId, assetId, variant) {
  if (!RESOURCES.has(resource) || !validId(entityId) || !validId(assetId) ||
      !VARIANTS.includes(variant)) return null;
  // This is the 4-tuple *inside* an already owner-/space-scoped cache.
  return [resource, entityId, assetId, variant].join('/');
}

// trustedMount is the host's actual constant canonical directory path, NOT a
// value supplied by callers/the browser. Omit it if the host only uses ./.
function safeMount(trustedMount) {
  if (trustedMount === undefined) return null;
  if (typeof trustedMount !== 'string' || !/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(trustedMount)) {
    throw new TypeError('trusted mount must be a canonical directory path');
  }
  return trustedMount;
}

export function ensureImageUrls(imageRef, resource, entityId, trustedMount) {
  if (!record(imageRef)) return imageRef;
  const mount = safeMount(trustedMount);
  const key = imageCacheKey(resource, entityId, imageRef.assetId, 'thumbnail');
  // Canonical same-asset alternate-variant paths may have been explicitly
  // returned by the authoritative backend when one variant is unavailable.
  // Keep a legitimate path as-is; never re-label original bytes as thumbnail.
  const allowed = new Set();
  if (key) for (const variant of VARIANTS) {
    const part = 'wardrobe-assets/' + imageCacheKey(resource, entityId, imageRef.assetId, variant);
    allowed.add('./' + part);
    allowed.add(part);
    if (mount !== null) allowed.add(mount + part);
  }
  function pathFor(field, variant) {
    if (!key) return '';
    const v = imageRef[field];
    if (missing(v)) return './wardrobe-assets/' + imageCacheKey(resource, entityId, imageRef.assetId, variant);
    // Unsafe/malformed paths are not "missing": suppress rather than silently
    // using them as external URLs, cross-entity redirects, or signed URLs.
    return typeof v === 'string' && allowed.has(v) ? v : '';
  }
  return {
    ...imageRef,
    thumbUrl: pathFor('thumbUrl', 'thumbnail'),
    originalUrl: pathFor('originalUrl', 'original'),
  };
}

export function repairEntityImageRefs(entity, resource, mount) {
  if (!record(entity) || !RESOURCES.has(resource)) return entity;
  const next = { ...entity };
  if (resource === 'outfits') {
    if (own(entity, 'coverImage')) next.coverImage = ensureImageUrls(entity.coverImage, resource, entity.id, mount);
  } else if (Array.isArray(entity.images)) {
    next.images = entity.images.map(image => ensureImageUrls(image, resource, entity.id, mount));
  }
  return next;
}

// The canonical current getToday returns plan itemIds, not nested garments.
// Some actual Muse projections enrich it with garment children. Apply this
// only to explicit garment fields the host has already classified as such.
// An outfit/plan/push id must never stand in for a garment's own id.
function repairPlan(plan, mount) {
  if (!record(plan)) return plan;
  const next = { ...plan };
  if (Array.isArray(plan.garments)) next.garments = plan.garments.map(g => repairEntityImageRefs(g, 'garments', mount));
  if (record(plan.garment)) next.garment = repairEntityImageRefs(plan.garment, 'garments', mount);
  if (Array.isArray(plan.items)) next.items = plan.items.map(item => {
    if (!record(item) || !record(item.garment)) return item;
    return { ...item, garment: repairEntityImageRefs(item.garment, 'garments', mount) };
  });
  return next;
}
function repairToday(today, options) {
  if (!record(today)) return today;
  const { mount, getVerifiedPushCoverBinding } = options;
  const next = repairPlan(today, mount);
  for (const key of ['primary', 'worn', 'latestPush']) {
    if (record(today[key])) next[key] = repairPlan(today[key], mount);
  }
  if (Array.isArray(today.backups)) next.backups = today.backups.map(p => repairPlan(p, mount));
  // No guessing push.id or outfitId -> asset owner. Use the current verified
  // binding supplied by the existing host. Without one, leave a placeholder.
  if (record(today.latestPush) && record(today.latestPush.collageImage)) {
    const binding = getVerifiedPushCoverBinding?.(today.latestPush);
    next.latestPush.collageImage = binding
      ? ensureImageUrls(today.latestPush.collageImage, binding.resource, binding.entityId, mount)
      : { ...today.latestPush.collageImage, thumbUrl:'', originalUrl:'' };
  }
  return next;
}

const LIST = new Map([['listGarments','garments'],['listOutfits','outfits'],['listWishlist','wishlist']]);
const DETAIL = new Map([['getGarment','garments'],['getOutfit','outfits'],['getWishlistItem','wishlist']]);

// Use only after the existing private host has authenticated the current owner
// and confirmed this cache read. Preserve all envelope errors, pagination,
// revisions, measurements, weather and syncVersion verbatim. Not a new API.
export function repairAuthenticatedReadResponse(action, response, options = {}) {
  if (options.imagesAuthorized !== true || !record(response) || !own(response, 'data') || own(response, 'error')) return response;
  const { data } = response;
  if (LIST.has(action) && record(data) && Array.isArray(data.items)) {
    return { ...response, data:{...data, items:data.items.map(e=>repairEntityImageRefs(e,LIST.get(action),options.mount))} };
  }
  if (DETAIL.has(action)) return { ...response, data:repairEntityImageRefs(data,DETAIL.get(action),options.mount) };
  if (action === 'getToday') return { ...response, data:repairToday(data,options) };
  return response;
}
