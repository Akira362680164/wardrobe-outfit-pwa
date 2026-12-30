import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWardrobeHost } from './wardrobe-host.mjs';

const origin = 'https://private.example';
const apiBase = 'https://wardrobe-backend.example';
const owner = { userId: 'owner', installationId: 'private-installation' };
const token = 'wdr_muse_' + 'a'.repeat(43);
const newToken = 'wdr_muse_' + 'b'.repeat(43);
const imagePath = 'garments/4cd2c96f-99d1-4ab2-90ab-8c9ef1ba0000/4cd2c96f-99d1-4ab2-90ab-8c9ef1ba0001/thumbnail';

function request(action = 'getSyncVersion', args = {}, overrides = {}) {
  return new Request(origin + '/space/closet/actions', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ action, args, actionCallId: 'call-1' }),
    ...overrides,
  });
}
function fixture(options = {}) {
  const calls = [];
  let storedToken = token;
  const handler = createWardrobeHost({
    origin, apiBase, mode: 'muse', mountPath: '/space/closet/', expectedPrincipal: owner,
    authenticate: async () => owner,
    getGrant: async () => storedToken,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, redirect: init.redirect, body: init.body });
      return Response.json({ data: { syncVersion: 42 } });
    },
    ...options,
  });
  return { handler, calls, setStored(t) { storedToken = t; } };
}
test('same-origin private host uses fixed target and server bearer, no credential in response', async () => {
  const { handler, calls } = fixture();
  const res = await handler(request());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(await res.json(), { data: { syncVersion: 42 } });
  assert.deepEqual(calls, [{ url: apiBase + '/api/agent/ui/actions', method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'x-wardrobe-ui-mode': 'muse',
      'Content-Type': 'application/json', 'x-wardrobe-request-id': 'call-1' },
    redirect: 'error', body: JSON.stringify({ action: 'getSyncVersion', args: {}, actionCallId: 'call-1' }) }]);
});

test('untrusted principals, wrong installation, spoofed headers and CSRF fail before credentials or API', async () => {
  for (const actor of [null, { ...owner, userId: 'stranger' }, { ...owner, installationId: 'other' }]) {
    let secretReads = 0;
    const { handler, calls } = fixture({ authenticate: async () => actor,
      getGrant: async () => { secretReads++; return token; } });
    const res = await handler(request('getSyncVersion', {}, {
      headers: { origin, 'content-type': 'application/json', 'oai-authenticated-user-id': owner.userId },
    }));
    assert.equal(res.status, 403);
    assert.equal(secretReads, 0);
    assert.equal(calls.length, 0);
  }
  for (const originHeader of [undefined, 'null', 'https://attacker.example']) {
    const { handler, calls } = fixture();
    const headers = { 'content-type': 'application/json', ...(originHeader ? { origin: originHeader } : {}) };
    const res = await handler(request('deleteGarment', {}, { headers }));
    assert.equal(res.status, 403);
    assert.equal(calls.length, 0);
  }
  const { handler, calls } = fixture();
  assert.equal((await handler(request('deleteGarment', {}, {
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-site' },
  }))).status, 403);
  assert.equal(calls.length, 0);
});

test('fixed routes reject unknown operations, client supplied token/identity/URL, GET actions and large body', async () => {
  const { handler, calls } = fixture();
  for (const action of ['createGarment', 'dropDatabase', 'list_grants']) {
    assert.equal((await handler(request(action))).status, 404);
  }
  assert.equal((await handler(request('getSyncVersion', {}, {
    body: JSON.stringify({ action: 'getSyncVersion', args: {}, actionCallId: '1',
      userId: 'stranger', base: 'https://attacker.example', token: 'abc' }),
  }))).status, 400);
  assert.equal((await handler(request('listGarments', {}, {
    body: JSON.stringify({ action: 'listGarments', args: { query: 'x'.repeat(131073) }, actionCallId: '1' }),
  }))).status, 413);
  assert.equal((await handler(new Request(origin + '/space/closet/actions'))).status, 405);
  assert.equal(await handler(new Request(origin + '/space/closet/index.html')), null);
  assert.equal(calls.length, 0);
  assert.throws(() => createWardrobeHost({ mode: 'muse', origin, apiBase: 'http://attacker.example',
    expectedPrincipal: owner, authenticate: async () => owner, getGrant: async () => token }));
});

test('pass through mutation and revision conflict current only; do not expose upstream secret/error', async () => {
  const cases = [
    [409, { error: { code: 'revision_conflict', current: { id: 'garment', revision: 17 } } }],
    [403, { error: 'forbidden Authorization: ' + token }],
    [500, { error: 'stack trace' }],
    [200, { data: { token } }],
  ];
  for (const [status, body] of cases) {
    let forwarded;
    const { handler } = fixture({ fetchImpl: async (_url, init) => {
      forwarded = JSON.parse(init.body);
      return Response.json(body, { status });
    } });
    const args = { id: 'garment', expectedRevision: 16, clientMutationId: 'save-1', patch: { name: 'new' } };
    const response = await handler(request('updateGarment', args));
    assert.deepEqual(forwarded.args, args);
    const value = await response.json();
    assert.ok(!JSON.stringify(value).includes(token));
    assert.ok(!JSON.stringify(value).includes('stack trace'));
    const expectedStatus = status === 200 || status === 500 ? 502 : status;
    assert.equal(response.status, expectedStatus);
    if (status === 409) assert.deepEqual(value.error.current, { id: 'garment', revision: 17 });
  }
});

test('rejected idempotency key is not incorrectly reported as a stale revision', async () => {
  const { handler } = fixture({ fetchImpl: async () => Response.json({
    error: { code: 'validation', message: 'internal detail' }
  }, { status: 409 }) });
  const response = await handler(request('updateGarment', { id: 'x', clientMutationId: 'retry-1' }));
  assert.equal(response.status, 409);
  const { error } = await response.json();
  assert.equal(error.code, 'validation');
  assert.notEqual(error.message, 'internal detail');
});

test('authenticated entity-bound images are private, bounded, no SVG and no redirects', async () => {
  const calls = [];
  const fixtureBytes = Uint8Array.of(137, 80, 78, 71);
  const { handler } = fixture({ fetchImpl: async (url, init) => {
    calls.push({ url, ...init });
    return new Response(fixtureBytes, { headers: { 'content-type': 'image/png', 'Set-Cookie': 'nope' } });
  } });
  const image = await handler(new Request(origin + '/space/closet/wardrobe-assets/' + imagePath));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('content-length'), '4');
  assert.equal(image.headers.get('set-cookie'), null);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), fixtureBytes);
  assert.equal(calls[0].url, apiBase + '/api/agent/ui/assets/' + imagePath);
  assert.equal(calls[0].redirect, 'error');
  for (const path of ['profiles/' + imagePath.split('/').slice(1).join('/'), imagePath.replace('thumbnail', 'other'),
    imagePath + '?token=abc']) {
    assert.ok([403, 404].includes((await handler(new Request(origin + '/space/closet/wardrobe-assets/' + path))).status));
  }
  assert.equal((await handler(new Request(origin + '/space/closet/wardrobe-assets/' + imagePath,
    { headers: { 'sec-fetch-site': 'cross-site' } }))).status, 403);
  assert.equal(calls.length, 1);
  const svg = fixture({ fetchImpl: async () => new Response('<svg />', { headers: { 'content-type': 'image/svg+xml' } }) });
  assert.equal((await svg.handler(new Request(origin + '/space/closet/wardrobe-assets/' + imagePath))).status, 502);
});

test('disconnected mode graceful status, and default Muse/Dot refuse token saving', async () => {
  const { handler, calls, setStored } = fixture();
  setStored(null);
  assert.deepEqual((await (await handler(request('getConnectionStatus'))).json()).data, {
    mode: 'muse', connected: false, scopes: [], syncVersion: 0, lastSyncedAt: '',
  });
  assert.equal((await handler(request('listGarments'))).status, 401);
  assert.equal((await handler(request('saveConnectionToken', { token: newToken, clientMutationId: 'save-2' }))).status, 403);
  assert.equal(calls.length, 0);
  const dot = fixture({ mode: 'dot', mountPath: '/' });
  const res = await dot.handler(new Request(origin + '/api/actions', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'saveConnectionToken', args: { token: newToken }, actionCallId: '1' }),
  }));
  assert.equal(res.status, 403);
  assert.equal(dot.calls.length, 0);
});

test('optional credential replacement proves owner binding and current scope before atomic persistence; never forwards token as args', async () => {
  let saved = token;
  let writes = 0;
  let proofs = 0;
  let backendChecks = 0;
  let binding = true;
  let active = true;
  const { handler } = fixture({
    getGrant: async () => saved,
    verifyAccountBinding: async (principal, candidate) => {
      assert.deepEqual(principal, owner);
      proofs++;
      return binding && candidate === newToken;
    },
    saveGrant: async (_principal, { token: candidate, expectedToken, clientMutationId }) => {
      writes++;
      assert.equal(expectedToken, saved);
      assert.equal(clientMutationId, 'save-2');
      saved = candidate;
      return 'stored';
    },
    fetchImpl: async (_url, init) => {
      backendChecks++;
      assert.equal(init.headers.Authorization, 'Bearer ' + newToken);
      assert.ok(!init.body.includes(newToken));
      return active ? Response.json({ data: {
        mode: 'muse', connected: true, scopes: ['wardrobe:read'], syncVersion: 42,
      } }) : Response.json({ error: 'revoked' }, { status: 401 });
    },
  });
  const req = () => request('saveConnectionToken', { token: newToken, clientMutationId: 'save-2' });
  binding = false;
  assert.equal((await handler(req())).status, 403);
  assert.equal(backendChecks, 0);
  binding = true;
  active = false;
  assert.equal((await handler(req())).status, 401);
  assert.equal(writes, 0);
  assert.equal(saved, token);
  active = true;
  const response = await handler(req());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.status.connected, true);
  assert.equal(saved, newToken);
  assert.equal(writes, 1);
  assert.equal(proofs, 3);
});
test('both private hosts forward the same personal grant', async () => {
  const dotToken = 'wdr_personal_' + 'c'.repeat(43);
  // Override the credential provider at construction, not from the browser.
  const host = fixture({ mode:'dot', mountPath:'/', getGrant: async()=>dotToken });
  const result = await host.handler(new Request(origin+'/api/actions',{method:'POST',headers:{origin,'content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify({action:'getSyncVersion',args:{},actionCallId:'dot-call'})}));
  assert.equal(result.status, 200);
  assert.equal(host.calls[0].headers.Authorization, 'Bearer '+dotToken);
  const muse = fixture({getGrant: async()=>dotToken});
  assert.equal((await muse.handler(request())).status, 200);
  assert.equal(muse.calls[0].headers.Authorization, 'Bearer '+dotToken);
});


test('all five explicitly registered image writes can carry a larger private JSON request',async()=>{
  for(const action of ['appendGarmentImage','createOutfit','updateOutfit','createWishlistItem','updateWishlistItem']){
    const {handler,calls}=fixture();
    const args={image:{mimeType:'image/png',base64:'a'.repeat(200000)}};
    const res=await handler(request(action,args));
    assert.equal(res.status,200);assert.equal(calls.length,1);
    assert.equal(JSON.parse(calls[0].body).action,action);
  }
  const {handler,calls}=fixture();
  const huge={text:'a'.repeat(200000)};
  assert.equal((await handler(request('updateGarment',huge))).status,413);
  assert.equal(calls.length,0);
});

test('forwards weather location actions, expanded CALL_ID format, and safe numeric Retry-After on 429', async () => {
  const validId = 'req.dot:1_' + 'x'.repeat(150);
  assert.equal(validId.length, 160);
  for (const action of ['searchWeatherLocations', 'listWeatherOverrides', 'setWeatherLocation', 'deletePackingList', 'updateImageProvenance', 'getWardrobeProfile', 'updateWardrobeProfile', 'recordGarmentObservation', 'updateGarmentObservation']) {
    const { handler, calls } = fixture();
    const res = await handler(request(action, {}, {
      body: JSON.stringify({ action, args: {}, actionCallId: validId }),
    }));
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].body).action, action);
  }
  const { handler: badIdHandler } = fixture();
  assert.equal((await badIdHandler(request('getSyncVersion', {}, {
    body: JSON.stringify({ action: 'getSyncVersion', args: {}, actionCallId: 'a'.repeat(161) }),
  }))).status, 400);

  const { handler: raOk } = fixture({
    fetchImpl: async () => Response.json({ error: { code: 'rate_limited', message: 'busy' } }, { status: 429, headers: { 'Retry-After': '45' } }),
  });
  const resOk = await raOk(request('searchWeatherLocations', { q: '杭州' }));
  assert.equal(resOk.status, 429);
  assert.equal(resOk.headers.get('retry-after'), '45');

  const { handler: raBad } = fixture({
    fetchImpl: async () => Response.json({ error: { code: 'rate_limited', message: 'busy' } }, { status: 429, headers: { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' } }),
  });
  const resBad = await raBad(request('searchWeatherLocations', { q: '杭州' }));
  assert.equal(resBad.status, 429);
  assert.equal(resBad.headers.get('retry-after'), null);
});

test('distinguishes mutation_conflict, mutation_in_progress, precondition_failed and 429 rate_limited cleanly', async () => {
  const cases = [
    [409, { error: { code: 'mutation_conflict', message: 'internal detail' } }, 409, 'mutation_conflict', '同一个操作编号已用于不同内容，请更换后重试'],
    [409, { error: { code: 'mutation_in_progress', message: 'internal detail' } }, 409, 'mutation_in_progress', '操作尚未完成，请稍后重试'],
    [409, { error: { code: 'precondition_failed', message: '请先取消实际穿着，再删除计划' } }, 409, 'precondition_failed', '请先取消实际穿着，再删除计划'],
    [409, { error: { code: 'precondition_failed', message: 'raw upstream internal detail' } }, 409, 'precondition_failed', '当前状态不允许此操作，请先调整后重试'],
    [409, { error: { code: 'precondition_failed', message: 'raw upstream leak ' + token } }, 502, 'server', '衣橱服务暂不可用，请稍后重试'],
    [429, { error: { code: 'rate_limited', message: 'upstream limit' } }, 429, 'rate_limited', '请求过于频繁，请稍后重试'],
  ];
  for (const [upStatus, upBody, expStatus, expCode, expMsg] of cases) {
    const { handler } = fixture({ fetchImpl: async () => Response.json(upBody, { status: upStatus }) });
    const res = await handler(request('removePlan', { planId: 'p', expectedRevision: 1, clientMutationId: 'c1' }));
    assert.equal(res.status, expStatus);
    const body = await res.json();
    assert.equal(body.error.code, expCode);
    assert.equal(body.error.message, expMsg);
    assert.ok(!JSON.stringify(body).includes(token));
  }
});
