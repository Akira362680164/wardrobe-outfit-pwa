import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import worker from '../dist/server/index.js';

// Use the bundled metadata when running from an extracted release.
const metadata = new URL(existsSync(new URL('../release-version.json', import.meta.url)) ? '../' : '../../../', import.meta.url);
const SITE = 'https://wardora-dot.example.test';
const API = 'https://api.example.test';
const fixtureToken = 'wdr_personal_' + 'z'.repeat(43);
const env = {
  WARDROBE_SITE_ORIGIN: SITE,
  WARDROBE_API_ORIGIN: API,
  WARDROBE_GRANT_TOKEN: fixtureToken,
  EXPECTED_OAI_USER_ID: 'owner-fixture',
  ASSETS: {
    fetch: async (req) =>
      new Response(await readFile('dist/client' + new URL(req.url).pathname), {
        headers: { 'content-type': 'text/html' },
      }),
  },
};

function make(path, { method = 'POST', body, identity = 'owner-fixture', origin = SITE, headers = {} } = {}) {
  return new Request(SITE + path, {
    method,
    headers: {
      ...(identity ? { 'oai-authenticated-user-id': identity } : {}),
      ...(origin ? { origin } : {}),
      'sec-fetch-site': 'same-origin',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
function rpc(method, params, id = 1) {
  return { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
}
const action = (name, args = {}) => ({ action: name, args, actionCallId: 'fixture-call' });
const asset = '/wardrobe-assets/garments/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/original';
const PNG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0);
function assertPrivate(res) {
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
}
async function assertNoLeak(res) {
  assert.ok(!(await res.clone().text()).includes(fixtureToken));
  assert.ok(!JSON.stringify([...res.headers]).includes(fixtureToken));
}

test('catalog discovery matches exported schemas and fails closed without secrets/origin', async () => {
  const exported = JSON.parse(await readFile(new URL('docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json', metadata), 'utf8'));
  assert.equal(exported.length, 46);
  const t = await worker.fetch(make('/mcp', { body: rpc('tools/list'), identity: null, origin: null }), {});
  const list = (await t.json()).result.tools;
  assert.equal(list.length, 46);
  assert.deepEqual(list, exported);
  assert.equal((await worker.fetch(make('/api/actions', { body: action('getSyncVersion') }), { ...env, WARDROBE_SITE_ORIGIN: '' })).status, 403);
  assert.equal((await worker.fetch(make('/api/actions', { body: action('getSyncVersion') }), { ...env, WARDROBE_API_ORIGIN: 'http://insecure.example.test' })).status, 401);
  assert.equal((await worker.fetch(make('/api/actions', { body: action('getSyncVersion'), identity: 'other-owner' }), env)).status, 401);
  assert.equal((await worker.fetch(make('/api/actions', { body: action('getSyncVersion'), origin: 'https://evil.example.test' }), env)).status, 403);
  const verRes = await worker.fetch(make('/api/worker-version', { method: 'GET', identity: null, origin: null }), env);
  assert.equal(verRes.status, 200);
  const ver = await verRes.json();
  const expectedVersion = JSON.parse(await readFile(new URL('release-version.json', metadata), 'utf8')).releaseVersion;
  assert.equal(ver.releaseVersion, expectedVersion);
  assert.equal(ver.toolCount, 46);
});

test('forwards new Stage 4 actions, 409/429 error codes, numeric Retry-After, and blocks credential echoes', async () => {
  const saved = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, body });
    if (url.endsWith('/api/agent/ui/actions')) {
      if (body.action === 'removePlan') {
        return Response.json({ error: { code: 'precondition_failed', message: '请先取消实际穿着，再删除计划' } }, { status: 409 });
      }
      if (body.action === 'searchWeatherLocations') {
        return Response.json({ error: { code: 'rate_limited', message: '过于频繁' } }, { status: 429, headers: { 'retry-after': '42' } });
      }
      if (body.action === 'getSyncVersion') {
        return Response.json({ error: { code: 'mutation_conflict', message: '幂等冲突' } }, { status: 409 });
      }
      if (body.action === 'getToday') {
        return Response.json({ data: { leak: fixtureToken } }, { status: 200 });
      }
      return Response.json({ data: { ok: true } });
    }
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { isError: false, content: [{ type: 'text', text: '{}' }] } });
  };
  try {
    const pre = await worker.fetch(make('/api/actions', { body: action('removePlan', { planId: 'x', expectedRevision: 1, clientMutationId: 'c1' }) }), env);
    assert.equal(pre.status, 409);
    assert.equal((await pre.json()).error.code, 'precondition_failed');

    const rl = await worker.fetch(make('/api/actions', { body: action('searchWeatherLocations', { q: '上海' }) }), env);
    assert.equal(rl.status, 429);
    assert.equal(rl.headers.get('retry-after'), '42');
    assert.equal((await rl.json()).error.code, 'rate_limited');

    const mc = await worker.fetch(make('/api/actions', { body: action('getSyncVersion') }), env);
    assert.equal(mc.status, 409);
    assert.equal((await mc.json()).error.code, 'mutation_conflict');

    const leak = await worker.fetch(make('/api/actions', { body: action('getToday') }), env);
    assert.equal(leak.status, 502);
    await assertNoLeak(leak);

    for (const name of ['listWeatherOverrides', 'deletePackingList', 'updateImageProvenance', 'getWardrobeProfile', 'updateWardrobeProfile', 'recordGarmentObservation', 'updateGarmentObservation']) {
      const r = await worker.fetch(make('/api/actions', { body: action(name, {}) }), env);
      assert.equal(r.status, 200, name);
      const m = await worker.fetch(make('/mcp', { body: rpc('tools/call', { name: name.toLowerCase(), arguments: {} }), origin: null }), env);
      assert.equal((await m.json()).result.isError, false, name);
    }
    assert.ok(seen.some((s) => s.url.endsWith('/wardrobe/mcp') && s.body.params.name === 'listWeatherOverrides'));
    assert.ok(seen.some((s) => s.url.endsWith('/wardrobe/mcp') && s.body.params.name === 'getWardrobeProfile'));
  } finally {
    globalThis.fetch = saved;
  }
});

test('image-sized requests allowed only for the five registered upload actions', async () => {
  const saved = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    calls.push(JSON.parse(init.body).action);
    return Response.json({ data: { ok: true } });
  };
  try {
    const large = 'x'.repeat(130 * 1024);
    for (const name of ['appendGarmentImage', 'createOutfit', 'updateOutfit', 'createWishlistItem', 'updateWishlistItem']) {
      assert.equal((await worker.fetch(make('/api/actions', { body: action(name, { image: large }) }), env)).status, 200, name);
    }
    for (const name of ['updateGarment', 'deletePackingList', 'updateImageProvenance', 'listWeatherOverrides']) {
      assert.equal((await worker.fetch(make('/api/actions', { body: action(name, { image: large }) }), env)).status, 413, name);
    }
    assert.deepEqual(calls, ['appendGarmentImage', 'createOutfit', 'updateOutfit', 'createWishlistItem', 'updateWishlistItem']);
  } finally {
    globalThis.fetch = saved;
  }
});

test('image proxy enforces MIME, magic bytes, redirects, size, and private binary output', async () => {
  const saved = globalThis.fetch;
  let mode = 'ok';
  globalThis.fetch = async () => {
    if (mode === 'svg') return new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
    if (mode === 'bad-magic') return new Response('html', { headers: { 'content-type': 'image/png' } });
    if (mode === 'redirect') return new Response(null, { status: 302, headers: { location: 'https://other.example.test' } });
    return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  };
  try {
    const ok = await worker.fetch(make(asset, { method: 'GET', origin: null }), env);
    assert.equal(ok.status, 200);
    assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), PNG);
    assertPrivate(ok);
    for (const variant of ['svg', 'bad-magic', 'redirect']) {
      mode = variant;
      assert.equal((await worker.fetch(make(asset, { method: 'GET', origin: null }), env)).status, 502);
    }
    const files = await readdir('dist/client/assets');
    for (const f of files) {
      const content = await readFile('dist/client/assets/' + f, 'utf8');
      assert.ok(!content.includes(fixtureToken));
    }
  } finally {
    globalThis.fetch = saved;
  }
});
