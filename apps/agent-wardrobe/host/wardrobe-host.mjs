/**
 * Same-origin actions and authenticated image proxy for a PRIVATE wardrobe host.
 * This module uses the standard Fetch API, not a speculative Muse or Sites SDK.
 * Integrators must supply authentication from verified host session/ingress and
 * credentials from server-side storage. Never serve this module as a static asset.
 */
const READS = new Set([
  'getConnectionStatus', 'getSyncVersion', 'getToday', 'listGarments', 'getGarment',
  'listLocations', 'listOutfits', 'getOutfit', 'listPlans', 'listPackingLists',
  'getPackingList', 'listWishlist', 'getWishlistItem', 'searchWeatherLocations',
  'listWeatherOverrides', 'getWardrobeProfile',
]);
const WRITES = new Set([
  'updateGarment', 'deleteGarment', 'setPrimaryImage', 'deleteGarmentImage',
  'adoptRecommendation', 'markWorn', 'cancelWorn', 'swapBackup', 'removePlan',
  'togglePackingItem', 'updateOutfit', 'deleteOutfit', 'updateWishlistItem',
  'setWishlistStatus', 'deleteWishlistItem', 'appendGarmentImage', 'createOutfit',
  'createWishlistItem', 'upsertPackingList', 'deletePackingList', 'updateImageProvenance',
  'setDailyRecommendations', 'setWeatherLocation',
  'updateWardrobeProfile', 'recordGarmentObservation', 'updateGarmentObservation',
]);
const RESPONSE_LIMIT = 16 * 1024 * 1024;
const REQUEST_LIMIT = 128 * 1024;
const UPLOAD_REQUEST_LIMIT = 12 * 1024 * 1024;
const UPLOAD_ACTIONS = new Set(['appendGarmentImage','createOutfit','updateOutfit','createWishlistItem','updateWishlistItem']);
const TOKEN = /^wdr_(muse|dot|personal)_[A-Za-z0-9_-]{30,256}$/;
const CALL_ID = /^[A-Za-z0-9._:-]{1,160}$/;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const ASSET_PATH = new RegExp(`^(garments|outfits|wishlist)/(${UUID})/(${UUID})/(original|thumbnail)$`);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MESSAGES = {
  not_connected: '尚未连接衣橱服务器或没有此权限',
  not_found: '记录不存在',
  revision_conflict: '记录已变化，请刷新后重试',
  mutation_conflict: '同一个操作编号已用于不同内容，请更换后重试',
  mutation_in_progress: '操作尚未完成，请稍后重试',
  precondition_failed: '当前状态不允许此操作，请先调整后重试',
  rate_limited: '请求过于频繁，请稍后重试',
  validation: '请求参数无效',
  server: '衣橱服务暂不可用，请稍后重试',
};
const SAFE_PRECONDITION_MESSAGES = new Set([
  '请先取消实际穿着，再删除计划',
  '当天已有实际穿着，请先取消确认',
  '只能采用尚未穿着的计划',
  '只能确认计划中的穿搭',
  '只能取消已确认的穿搭',
  '只有尚未确认穿着的备选计划可以切换',
  '当天有其他关联穿着记录，请先在衣橱内处理，以免影响穿着历史',
  '该实际穿搭未关联可恢复的唯一计划，请在衣橱中取消',
  '该计划已是当前主计划',
  '当天存在多个主计划，请先整理计划',
]);

function headers(extra = {}) {
  return {
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  };
}
function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: headers({ 'Content-Type': 'application/json; charset=utf-8', ...extra }),
  });
}
function failed(status, code, message = MESSAGES[code], extra = {}) {
  return json({ error: { code, message } }, status, extra);
}
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function parseHttpsOrigin(input, label) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.pathname !== '/') {
    throw new TypeError(`${label} must be a fixed HTTPS origin`);
  }
  return url.origin;
}
function actorMatches(a, b) {
  return a?.userId === b.userId && a?.installationId === b.installationId;
}
function wellFormedToken(token) {
  return typeof token === 'string' && TOKEN.test(token);
}
async function readLimited(message, limit) {
  const contentLength = message.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > limit)) {
    throw new RangeError('body limit exceeded');
  }
  if (!message.body) return new Uint8Array();
  const reader = message.body.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new RangeError('body limit exceeded');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}
async function readJson(message, limit) {
  const type = message.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new TypeError('expected JSON');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(message, limit)));
}
function errorForStatus(status, upstreamError, retryAfterHeader) {
  if (status === 401 || status === 403) return failed(status, 'not_connected');
  if (status === 404) return failed(404, 'not_found');
  if (status === 429) {
    const extra = {};
    const ra = typeof retryAfterHeader === 'string' ? retryAfterHeader.trim() : '';
    if (/^\d{1,6}$/.test(ra)) extra['Retry-After'] = ra;
    return failed(429, 'rate_limited', MESSAGES.rate_limited, extra);
  }
  if (status === 409) {
    const code = upstreamError?.code;
    if (code === 'mutation_conflict') return failed(409, 'mutation_conflict');
    if (code === 'mutation_in_progress') return failed(409, 'mutation_in_progress');
    if (code === 'precondition_failed') {
      const msg = typeof upstreamError?.message === 'string' && SAFE_PRECONDITION_MESSAGES.has(upstreamError.message)
        ? upstreamError.message : MESSAGES.precondition_failed;
      return failed(409, 'precondition_failed', msg);
    }
    const current = upstreamError?.current;
    return json({ error: { code: 'revision_conflict',
      message: MESSAGES.revision_conflict, ...(current !== undefined ? { current } : {}) } }, 409);
  }
  if (status === 400 || status === 422) return failed(status, 'validation');
  return failed(502, 'server');
}
function csrfAllowed(req, origin, isPost) {
  const source = req.headers.get('origin');
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && !['same-origin', 'none'].includes(fetchSite)) return false;
  // All state-changing calls are JSON POSTs from the same-origin UI.
  if (isPost) return source === origin;
  // Allow same-origin img downloads or a direct top-level navigation.
  return source === null || source === origin;
}
function disconnected(mode) {
  return { data: { mode, connected: false, scopes: [], syncVersion: 0, lastSyncedAt: '' } };
}

/**
 * @typedef {{ userId: string; installationId: string }} Principal
 *
 * @param {{
 *   mode: 'muse' | 'dot',
 *   origin: string,
 *   mountPath?: string,
 *   apiBase: string,
 *   expectedPrincipal: Principal,
 *   authenticate(request: Request): Promise<Principal | null>,
 *   getGrant(principal: Principal): Promise<string | null>,
 *   verifyAccountBinding?: (principal: Principal, token: string) => Promise<boolean>,
 *   saveGrant?: (principal: Principal, input: {
 *     token: string; expectedToken: string | null; clientMutationId: string
 *   }) => Promise<'stored' | 'conflict'>,
 *   fetchImpl?: typeof fetch,
 * }} config
 *
 * Returned function handles only private API/image routes, returning null for
 * unrelated static paths. The caller must separately protect static access.
 * Optional saveGrant must atomically compare-and-set and replay identical writes;
 * verifyAccountBinding must independently prove the host identity belongs to
 * the Wardora account behind the exact token, not merely validate its syntax.
 */
export function createWardrobeHost(config) {
  const { mode, authenticate, getGrant, verifyAccountBinding, saveGrant,
    fetchImpl = globalThis.fetch.bind(globalThis) } = config;
  if (mode !== 'muse' && mode !== 'dot') throw new TypeError('invalid host mode');
  const origin = parseHttpsOrigin(config.origin, 'origin');
  const apiBase = parseHttpsOrigin(config.apiBase, 'apiBase');
  const principal = Object.freeze({ ...config.expectedPrincipal });
  if (!principal.userId || !principal.installationId
    || typeof authenticate !== 'function' || typeof getGrant !== 'function') {
    throw new TypeError('private host requires a fixed owner, installation, authentication and credentials');
  }
  const mount = config.mountPath ?? '/';
  if (!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(mount) || (mode === 'dot' && mount !== '/')) {
    throw new TypeError('mountPath must be a canonical directory path (Dot uses root)');
  }
  const actionsPath = mode === 'dot' ? '/api/actions' : `${mount}actions`;
  const assetPrefix = `${mount}wardrobe-assets/`;
  const apiRoot = `${apiBase}/api/agent/ui`;

  async function upstream(token, path, options = {}) {
    return fetchImpl(`${apiRoot}${path}`, {
      ...options,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${token}`,
        'x-wardrobe-ui-mode': mode,
        ...options.headers,
      },
    });
  }
  async function callUi(token, payload) {
    const reply = await upstream(token, '/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-wardrobe-request-id': payload.actionCallId },
      body: JSON.stringify(payload),
    });
    let result;
    if (reply.ok || reply.status === 409) {
      result = await readJson(reply, RESPONSE_LIMIT);
      // Do not re-expose a credential if an upstream response accidentally echoed it.
      if (JSON.stringify(result).includes(token)) return failed(502, 'server');
    }
    // A conflicting idempotency key is not a stale entity revision: refreshing
    // the item cannot fix reuse of the same id for a different request.
    if (reply.status === 409 && result?.error?.code === 'validation') return failed(409, 'validation');
    if (!reply.ok) return errorForStatus(reply.status, result?.error, reply.headers.get('retry-after'));
    if (!isRecord(result) || !('data' in result) || 'error' in result) return failed(502, 'server');
    return json({ data: result.data });
  }

  return async function handle(request) {
    const url = new URL(request.url);
    const imageRoute = url.pathname.startsWith(assetPrefix);
    const actionRoute = url.pathname === actionsPath;
    if (!actionRoute && !imageRoute) return null;
    if (url.origin !== origin || url.search) return failed(403, 'not_connected');
    const isPost = actionRoute;
    const expectedMethod = isPost ? 'POST' : 'GET';
    if (request.method !== expectedMethod) return failed(405, 'validation', MESSAGES.validation, { Allow: expectedMethod });
    if (!csrfAllowed(request, origin, isPost)) return failed(403, 'not_connected');
    try {
      const actor = await authenticate(request);
      if (!actorMatches(actor, principal)) return failed(403, 'not_connected');

      if (imageRoute) {
        const part = url.pathname.slice(assetPrefix.length);
        if (!ASSET_PATH.test(part)) return failed(404, 'not_found');
        const token = await getGrant(principal);
        if (!wellFormedToken(token)) return failed(401, 'not_connected');
        const reply = await upstream(token, `/assets/${part}`, { method: 'GET' });
        if (!reply.ok) return errorForStatus(reply.status);
        const type = reply.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!IMAGE_TYPES.has(type)) return failed(502, 'server');
        const bytes = await readLimited(reply, RESPONSE_LIMIT);
        if (bytes.byteLength === 0) return failed(502, 'server');
        return new Response(bytes, { status: 200, headers: headers({
          'Content-Type': type, 'Content-Length': String(bytes.byteLength),
        }) });
      }

      let payload;
      try { payload = await readJson(request, UPLOAD_REQUEST_LIMIT); }
      catch (error) { return failed(error instanceof RangeError ? 413 : 400, 'validation'); }
      if (!isRecord(payload) || Object.keys(payload).some(key => !['action', 'args', 'actionCallId'].includes(key))
        || typeof payload.action !== 'string' || !isRecord(payload.args)
        || !CALL_ID.test(payload.actionCallId ?? '') || typeof payload.actionCallId !== 'string') {
        return failed(400, 'validation');
      }
      const { action, args, actionCallId } = payload;
      if (!UPLOAD_ACTIONS.has(action) && new TextEncoder().encode(JSON.stringify(payload)).byteLength > REQUEST_LIMIT) return failed(413, 'validation');
      if (action === 'saveConnectionToken') {
        if (mode !== 'muse') return failed(403, 'not_connected');
        if (!verifyAccountBinding || !saveGrant) {
          return failed(403, 'not_connected', '此宿主尚未配置安全的账号绑定，请由管理员在服务端配置授权');
        }
        if (Object.keys(args).some(key => !['token', 'clientMutationId'].includes(key))
          || !wellFormedToken(args.token) || typeof args.clientMutationId !== 'string'
          || !CALL_ID.test(args.clientMutationId)) return failed(400, 'validation');
        const token = args.token;
        // Independently verify the proposed token's Wardora account and current grant.
        if (!await verifyAccountBinding(principal, token)) return failed(403, 'not_connected');
        const prior = await getGrant(principal);
        const validated = await callUi(token, { action: 'getConnectionStatus', args: {}, actionCallId });
        if (!validated.ok) return failed(validated.status, 'not_connected', '无法验证账号授权，未保存 Token');
        const valid = (await validated.json()).data;
        if (!isRecord(valid) || valid.connected !== true || !Array.isArray(valid.scopes)
          || !valid.scopes.includes('wardrobe:read')) return failed(403, 'not_connected');
        const saved = await saveGrant(principal, { token, expectedToken: prior ?? null,
          clientMutationId: args.clientMutationId });
        if (saved !== 'stored') return failed(409, 'revision_conflict');
        if (await getGrant(principal) !== token) return failed(502, 'server');
        return json({ data: { status: valid } });
      }
      if (!READS.has(action) && !WRITES.has(action)) return failed(404, 'not_found');
      const token = await getGrant(principal);
      if (!wellFormedToken(token)) {
        return action === 'getConnectionStatus' ? json(disconnected(mode)) : failed(401, 'not_connected');
      }
      return await callUi(token, { action, args, actionCallId });
    } catch {
      // Never reflect raw fetch exceptions, credential storage errors or upstream payloads.
      return failed(502, 'server');
    }
  };
}
