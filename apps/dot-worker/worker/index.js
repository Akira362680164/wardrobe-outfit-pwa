// The build inserts the exact discovery catalog exported from services/wardrobe-api.
const TOOLS = /*__TOOL_CATALOG__*/ [];
const RELEASE_META = /*__RELEASE_META__*/ {};
// Sites may normalize native plugin names to lowercase; only map uniquely
// registered aliases back to their exact upstream spelling.
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const LOWERCASE_TOOL_ALIASES = new Map();
for (const name of TOOL_NAMES) {
  const alias = name.toLowerCase();
  LOWERCASE_TOOL_ALIASES.set(alias, LOWERCASE_TOOL_ALIASES.has(alias) ? null : name);
}
function canonicalToolName(name) {
  if (typeof name !== 'string') return null;
  if (TOOL_NAMES.has(name)) return name;
  return name === name.toLowerCase() ? (LOWERCASE_TOOL_ALIASES.get(name) ?? null) : null;
}
const UI_NAMES = new Set(TOOLS.filter((t) => t.annotations && t.name !== 'getWardrobeImage').map((t) => t.name));
const API_REQUEST_MAX = 128 * 1024;
const API_IMAGE_REQUEST_MAX = 12 * 1024 * 1024;
const API_IMAGE_ACTIONS = new Set(['appendGarmentImage', 'createOutfit', 'updateOutfit', 'createWishlistItem', 'updateWishlistItem']);
const MCP_REQUEST_MAX = 18 * 1024 * 1024;
const JSON_RESPONSE_MAX = 10 * 1024 * 1024;
const IMAGE_RESPONSE_MAX = 16 * 1024 * 1024;
const TOKEN_PATTERN = /^wdr_personal_[A-Za-z0-9_-]{43}$/;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const IMAGE_PATH = new RegExp(`^/wardrobe-assets/(garments|outfits|wishlist)/(${UUID})/(${UUID})/(thumbnail|original)$`);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MCP_PARAM_NAMES = new Set(['name', 'arguments', '_meta']);
const ACTION_CODES = new Set([
  'not_connected',
  'not_found',
  'revision_conflict',
  'mutation_conflict',
  'mutation_in_progress',
  'precondition_failed',
  'rate_limited',
  'validation',
  'server',
  'network',
]);

function parseHttpsOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) {
      return null;
    }
    return u.origin;
  } catch {
    return null;
  }
}

function siteOrigin(env) {
  return parseHttpsOrigin(env?.WARDROBE_SITE_ORIGIN);
}

function apiOrigin(env) {
  return parseHttpsOrigin(env?.WARDROBE_API_ORIGIN);
}

function headers(extra = {}) {
  return {
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    ...extra,
  };
}
function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: headers({ 'content-type': 'application/json; charset=utf-8', ...extra }),
  });
}
function fail(status, code, message, extra = {}) {
  return json({ error: { code, message } }, status, extra);
}
function denied() {
  return fail(401, 'not_connected', '请从本人私有 Site 登录访问。');
}
function connectionMissing() {
  return fail(401, 'not_connected', '衣橱服务器授权尚未在私有服务器配置，或已撤销。');
}
function plain(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function identity(req, env) {
  const id = req.headers.get('oai-authenticated-user-id');
  if (!id || id.length > 512 || /[\r\n,]/.test(id)) return null;
  const expected = typeof env?.EXPECTED_OAI_USER_ID === 'string' ? env.EXPECTED_OAI_USER_ID.trim() : '';
  if (expected && id !== expected) return null;
  return id;
}
function credential(env) {
  const api = apiOrigin(env);
  const token = typeof env?.WARDROBE_GRANT_TOKEN === 'string' ? env.WARDROBE_GRANT_TOKEN.trim() : '';
  if (!api) return null;
  return TOKEN_PATTERN.test(token) ? { api, token } : null;
}
function csrf(req, env, { post = false } = {}) {
  const expectedOrigin = siteOrigin(env);
  if (!expectedOrigin) return false;
  const origin = req.headers.get('origin');
  const site = req.headers.get('sec-fetch-site');
  if (origin !== null && origin !== expectedOrigin) return false;
  if (post && origin !== expectedOrigin) return false;
  if (site !== null && site !== 'same-origin' && !(site === 'none' && !post)) return false;
  return true;
}
function safeRetryAfter(remote) {
  const raw = remote.headers.get('retry-after');
  if (raw && /^\d{1,6}$/.test(raw.trim())) return { 'retry-after': raw.trim() };
  return {};
}
async function limitedBytes(msg, max, { allowEmpty = false } = {}) {
  const declared = msg.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > max)) throw new RangeError('body_size');
  if (!msg.body) {
    if (allowEmpty) return new Uint8Array();
    throw new Error('empty_body');
  }
  const reader = msg.body.getReader();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new RangeError('body_size');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!allowEmpty && size === 0) throw new Error('empty_body');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}
function isJson(msg) {
  return (msg.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';
}
function jsonDecode(bytes) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}
async function readJson(msg, max) {
  if (!isJson(msg)) throw new Error('json_type');
  return jsonDecode(await limitedBytes(msg, max));
}
async function upstream(api, token, path, { method = 'POST', body } = {}) {
  return fetch(api + path, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(35_000),
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/json, text/event-stream',
      'x-wardrobe-ui-mode': 'dot',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function credentialEcho(obj, token) {
  return JSON.stringify(obj).includes(token);
}
function validActionEnvelope(v) {
  return (
    plain(v) &&
    Object.keys(v).every((k) => ['action', 'args', 'actionCallId'].includes(k)) &&
    UI_NAMES.has(v.action) &&
    plain(v.args) &&
    typeof v.actionCallId === 'string' &&
    /^[A-Za-z0-9._:-]{1,160}$/.test(v.actionCallId)
  );
}
async function actions(req, env) {
  if (req.method !== 'POST') return fail(405, 'validation', '此接口仅支持 POST。', { allow: 'POST' });
  if (!identity(req, env)) return denied();
  if (!csrf(req, env, { post: true })) return fail(403, 'not_connected', '请求来源无效。');
  const creds = credential(env);
  if (!creds) return connectionMissing();
  let payload;
  try {
    if (!isJson(req)) throw new Error('json_type');
    const bytes = await limitedBytes(req, API_IMAGE_REQUEST_MAX);
    payload = jsonDecode(bytes);
    if (bytes.byteLength > API_REQUEST_MAX && !API_IMAGE_ACTIONS.has(payload?.action)) throw new RangeError('body_size');
  } catch (e) {
    return fail(e instanceof RangeError ? 413 : 400, 'validation', '操作参数无效或过大。');
  }
  if (!validActionEnvelope(payload)) return fail(400, 'validation', '未知或无效的衣橱操作。');
  try {
    const remote = await upstream(creds.api, creds.token, '/api/agent/ui/actions', { body: payload });
    if (remote.status >= 300 && remote.status < 400) return fail(502, 'server', '服务器返回异常。');
    const result = await readJson(remote, JSON_RESPONSE_MAX);
    if (credentialEcho(result, creds.token) || !plain(result)) return fail(502, 'server', '服务器返回异常。');
    if (remote.ok && Object.hasOwn(result, 'data') && !Object.hasOwn(result, 'error')) return json({ data: result.data });
    if (!remote.ok && plain(result.error) && ACTION_CODES.has(result.error.code) && typeof result.error.message === 'string') {
      const extra = remote.status === 429 ? safeRetryAfter(remote) : {};
      return json(
        {
          error: {
            code: result.error.code,
            message: result.error.message,
            ...(Object.hasOwn(result.error, 'current') ? { current: result.error.current } : {}),
          },
        },
        remote.status,
        extra,
      );
    }
    if (remote.status === 401 || remote.status === 403) return connectionMissing();
    return fail(502, 'server', '衣橱服务暂不可用，请稍后重试。');
  } catch {
    return fail(502, 'server', '衣橱服务暂不可用，请稍后重试。');
  }
}
function rpcError(id, code, message, status = 200) {
  return json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, status);
}
function toolError(id, code, message) {
  const structuredContent = { error: { code, message } };
  return json({
    jsonrpc: '2.0',
    id: id ?? null,
    result: { isError: true, structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] },
  });
}
async function mcp(req, env) {
  if (req.method !== 'POST') return rpcError(null, -32600, 'POST required', 405);
  let packet;
  try {
    packet = await readJson(req, MCP_REQUEST_MAX);
  } catch (e) {
    return rpcError(null, -32700, 'Invalid or oversized JSON', e instanceof RangeError ? 413 : 400);
  }
  if (
    !plain(packet) ||
    packet.jsonrpc !== '2.0' ||
    typeof packet.method !== 'string' ||
    !(packet.id === undefined || packet.id === null || typeof packet.id === 'string' || typeof packet.id === 'number')
  ) {
    return rpcError(null, -32600, 'Invalid Request', 400);
  }
  const { method, id } = packet;
  if (method === 'server/discover') {
    return json({ jsonrpc: '2.0', id: id ?? null, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } });
  }
  if (method === 'initialize') {
    return json({
      jsonrpc: '2.0',
      id: id ?? null,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'wardora-dot', version: '1.1.0' } },
    });
  }
  if (method === 'tools/list') return json({ jsonrpc: '2.0', id: id ?? null, result: { tools: TOOLS } });
  if (method === 'ping') return json({ jsonrpc: '2.0', id: id ?? null, result: {} });
  if (method === 'notifications/initialized') return new Response(null, { status: 202, headers: headers() });
  if (method !== 'tools/call') return rpcError(id, -32601, 'Method not found');
  if (!identity(req, env)) return rpcError(id, -32001, 'Private Site identity required', 401);
  if (req.headers.get('origin') !== null && !csrf(req, env, { post: true })) return rpcError(id, -32001, 'Invalid Origin', 403);
  const params = packet.params;
  const name = plain(params) ? canonicalToolName(params.name) : null;
  const paramsObject = plain(params);
  const argsValid = paramsObject && (params.arguments === undefined || plain(params.arguments));
  const metaValid = paramsObject && (params._meta === undefined || plain(params._meta));
  const unknownKeys = paramsObject && Object.keys(params).some((k) => !MCP_PARAM_NAMES.has(k));
  if (!paramsObject || unknownKeys || !name || !argsValid || !metaValid) {
    return toolError(id, 'validation', '未知或无效的衣橱工具。');
  }
  const creds = credential(env);
  if (!creds) return toolError(id, 'not_connected', '衣橱服务器尚未安全配置，请在 Site Secrets 中录入授予本人使用的凭据。');
  try {
    const remote = await upstream(creds.api, creds.token, '/wardrobe/mcp', {
      body: { jsonrpc: '2.0', id: id ?? null, method: 'tools/call', params: { name, arguments: params.arguments ?? {} } },
    });
    if (remote.status >= 300 && remote.status < 400) return toolError(id, 'server', '衣橱服务返回异常。');
    const result = await readJson(remote, JSON_RESPONSE_MAX);
    if (credentialEcho(result, creds.token) || !plain(result)) return toolError(id, 'server', '衣橱服务返回异常。');
    if (remote.status === 401 || remote.status === 403) {
      if (plain(result.result) && result.result.isError === true && Array.isArray(result.result.content)) {
        return json({ jsonrpc: '2.0', id: id ?? null, result: result.result });
      }
      return toolError(id, 'not_connected', '衣橱授权无效或权限不足。');
    }
    if (result.jsonrpc === '2.0' && result.id === (id ?? null)) {
      if (plain(result.result) && Array.isArray(result.result.content)) return json({ jsonrpc: '2.0', id: id ?? null, result: result.result });
      if (plain(result.error) && typeof result.error.code === 'number') return json({ jsonrpc: '2.0', id: id ?? null, error: result.error }, remote.status);
    }
    return toolError(id, 'server', '衣橱服务返回异常。');
  } catch {
    return toolError(id, 'server', '衣橱服务暂不可用，请稍后重试。');
  }
}
function magic(bytes, mime) {
  if (mime === 'image/png') return bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v);
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === 'image/webp') return bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  return false;
}
async function images(req, env, path) {
  if (req.method !== 'GET') return fail(405, 'validation', '此接口仅支持 GET。', { allow: 'GET' });
  if (!identity(req, env)) return denied();
  if (!csrf(req, env)) return fail(403, 'not_connected', '请求来源无效。');
  const matched = IMAGE_PATH.exec(path);
  if (!matched || new URL(req.url).search) return fail(404, 'not_found', '图片不存在。');
  const creds = credential(env);
  if (!creds) return connectionMissing();
  try {
    const remote = await upstream(creds.api, creds.token, '/api/agent/ui/assets/' + matched.slice(1).join('/'), { method: 'GET' });
    if (!remote.ok) {
      if (remote.status === 401 || remote.status === 403) return connectionMissing();
      if (remote.status === 404) return fail(404, 'not_found', '图片不存在。');
      return fail(502, 'server', '图片服务暂不可用。');
    }
    const mime = (remote.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES.has(mime)) return fail(502, 'server', '图片类型异常。');
    const bytes = await limitedBytes(remote, IMAGE_RESPONSE_MAX);
    if (!magic(bytes, mime)) return fail(502, 'server', '图片类型异常。');
    return new Response(bytes, { headers: headers({ 'content-type': mime, 'content-length': String(bytes.byteLength) }) });
  } catch {
    return fail(502, 'server', '图片服务暂不可用。');
  }
}
async function assets(req, env, path) {
  if (!['GET', 'HEAD'].includes(req.method)) return fail(405, 'validation', '不支持该方法。', { allow: 'GET, HEAD' });
  if (!identity(req, env)) return denied();
  const expectedOrigin = siteOrigin(env);
  if (!expectedOrigin || !env?.ASSETS?.fetch) return fail(503, 'server', '静态资源未就绪。');
  if (path !== '/' && path !== '/index.html' && !/^\/assets\/[A-Za-z0-9._-]+$/.test(path)) return fail(404, 'not_found', '页面不存在。');
  const resp = await env.ASSETS.fetch(new Request(expectedOrigin + (path === '/' ? '/index.html' : path), { method: req.method }));
  const outHeaders = new Headers(resp.headers);
  for (const [k, v] of Object.entries(headers())) outHeaders.set(k, v);
  outHeaders.delete('set-cookie');
  outHeaders.set(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
  );
  return new Response(resp.body, { status: resp.status, headers: outHeaders });
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === '/api/identity') {
      if (req.method !== 'GET') return fail(405, 'validation', '此接口仅支持 GET。', { allow: 'GET' });
      if (!csrf(req, env)) return fail(403, 'not_connected', '请求来源无效。');
      const id = identity(req, env);
      return id ? json({ data: { siteUserId: id } }) : denied();
    }
    if (path === '/api/worker-version') {
      if (req.method !== 'GET') return fail(405, 'validation', '此接口仅支持 GET。', { allow: 'GET' });
      return json(RELEASE_META, 200);
    }
    if (path === '/mcp') return mcp(req, env);
    if (path === '/api/actions') return actions(req, env);
    if (path.startsWith('/wardrobe-assets/')) return images(req, env, path);
    return assets(req, env, path);
  },
};
