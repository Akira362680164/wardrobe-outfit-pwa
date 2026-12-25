/** Real CLI + HTTP + PostgreSQL + storage acceptance. Run only on a brand-new loopback DB. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { resolveAuthMode } from "../src/auth/mode.js";
import { redactSensitiveLogValue } from "../src/shared/redact.js";
import { hashToken } from "../src/security/token-hash.js";
import { PersonalAgentGrantService } from "../src/agent/grants.js";
import { getPostgresPool, closeDatabase } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { buildApp } from "../src/app.js";
import type { FastifyInstance } from "fastify";
import { createWardrobeHost } from "../../../apps/agent-wardrobe/host/wardrobe-host.mjs";

const url = new URL(process.env.DATABASE_URL ?? "invalid:");
assert.ok(url.hostname === "127.0.0.1" && url.pathname === "/wardrobe_token_only_test" &&
  !url.search && url.protocol === "postgresql:", "Require disposable loopback test db");
assert.equal(process.env.WARDROBE_AUTH_MODE, "token-only");
assert.equal(resolveAuthMode(undefined, "production"), "token-only");
const root = await mkdtemp(join(tmpdir(), "wardora-owner-e2e-"));
process.env.WARDROBE_STORAGE_ROOT = root;
const exec = promisify(execFile);
const secrets: string[] = [];
function inspectNoLeak(value: unknown) {
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  assert.ok(secrets.every(secret => !raw.includes(secret)), "Plaintext token leaked");
}
async function cli(...args: string[]) {
  try {
    const reply = await exec(process.execPath, ["dist/cli/agent-owner.js", ...args], { env: process.env, timeout:20_000 });
    // Only approve/rotate are permitted to return a newly issued token.
    inspectNoLeak(reply.stderr);
    if (args[0] !== "approve" && args[0] !== "rotate") inspectNoLeak(reply.stdout);
    const output = JSON.parse(reply.stdout);
    if (output.accessToken) {
      assert.ok(args[0] === "approve" || args[0] === "rotate", "Unexpected credential result");
      secrets.push(output.accessToken);
    }
    return { ok: true, output };
  } catch (error: any) {
    if (error instanceof assert.AssertionError) throw error;
    assert.ok(typeof error.stderr === "string" && typeof error.stdout === "string");
    inspectNoLeak(error.stdout); inspectNoLeak(error.stderr);
    return { ok: false, code: error.stderr.trim() };
  }
}
let app: FastifyInstance | undefined;
const ui = "/api/agent/ui/actions";
const raw = "/api/agent/actions";
async function call(method: "GET"|"POST"|"DELETE", url: string, token: string|undefined, data: unknown, expected: number, binary = false) {
  const answer = await app!.inject({ method, url, headers: token ? { authorization: "Bearer "+token } : {},
    ...(data !== undefined ? { payload: JSON.stringify(data), headers: { ...(token ? {authorization: "Bearer "+token} : {}), "content-type": "application/json" } } : {}) });
  assert.ok(answer.statusCode === expected, "Unexpected HTTP status "+answer.statusCode+" for "+method+" "+url.split("/").slice(0,4).join("/"));
  inspectNoLeak(answer.headers); inspectNoLeak(answer.body);
  return binary ? answer.rawPayload : answer.json();
}
const action = (path:string,token:string|undefined,action:string,args:Record<string,unknown>,status=200) =>
  call("POST",path,token,{action,args},status);
const scopeRead = "wardrobe:read";
const scopeAll = "wardrobe:read,wardrobe:write,images:read";
const scopeImage = "wardrobe:read,images:read";
const p = getPostgresPool();
try {
  assert.equal((await p.query("SELECT count(*)::int AS total FROM pg_tables WHERE schemaname='public'")).rows[0].total, 0);
  await runMigrations();
  app = buildApp({ authMode:"token-only", imageCropReadinessCheck:async()=>true,
    jwtReadinessCheck:async()=>false,emailReadinessCheck:()=>false });
  await app.ready();
  // Auth providers not needed. Health still requires DB/storage/crop.
  assert.equal((await app.inject({method:"GET",url:"/api/ready"})).statusCode,200);
  // No public signup or grant-admin endpoints, even if an account JWT were supplied.
  const oldPaths = app.printRoutes();
  assert.ok(!oldPaths.includes("register") && !oldPaths.includes("login") && !oldPaths.includes("grants"));
  for (const endpoint of ["/api/auth/register","/api/auth/login","/api/auth/email/send-code",
    "/api/auth/password/reset/request","/api/auth/wechat/phone-login","/api/auth/refresh",
    "/api/agent/grants"]) await call("POST",endpoint,undefined,{phone:"+12025550101",password:"synthetic-only",deviceId:"test"},404);
  await action(ui,undefined,"getConnectionStatus",{},401);
  // First invitation races with itself: exactly one owner/one token succeeds.
  const concurrent = await Promise.all([
    cli("approve","fixture-a",scopeAll), cli("approve","fixture-a",scopeAll),
  ]);
  assert.equal(concurrent.filter(x=>x.ok).length,1);
  assert.equal(concurrent.find(x=>!x.ok)?.code,"grant_exists");
  const a = concurrent.find(x=>x.ok)!.output;
  assert.equal((await cli("approve","fixture-a",scopeImage)).code,"grant_exists");
  const readOnly = (await cli("approve","fixture-reader",scopeRead)).output;
  const other = (await cli("approve","fixture-b",scopeAll)).output;
  assert.ok(a.owner.id !== readOnly.owner.id && a.owner.id !== other.owner.id && a.accessToken !== other.accessToken);
  assert.ok(a.accessToken.startsWith("wdr_personal_"));
  assert.equal((await cli("approve","fixture-c","wardrobe:write")).code,"invalid_request");
  assert.equal((await cli("approve","fixture-c","wardrobe:read,admin:write")).code,"invalid_request");
  assert.equal((await cli("approve","fixture-c","wardrobe:read,wardrobe:read")).code,"invalid_request");
  // Even a DB client bypassing the CLI cannot insert a second active personal grant.
  let uniqueness = false;
  try { await new PersonalAgentGrantService().create({userId:a.owner.id,client:"personal",label:"bypass",scopes:["wardrobe:read"]}); }
  catch (e: any) { uniqueness = e.cause?.code === "23505" || e.code === "23505"; }
  assert.ok(uniqueness,"Active owner token uniqueness is not enforced by DB");
  const allOwners=(await cli("list")).output.owners;
  assert.equal(allOwners.length,3);
  assert.equal(allOwners.find((v:any)=>v.key==="fixture-a").grants.length,1);
  inspectNoLeak(allOwners);
  const stored=(await p.query("select id,token_hash from personal_agent_grants")).rows;
  assert.equal(stored.length,3);
  for(const {id,token_hash} of stored) {
    const expectedGrant = [a,readOnly,other].find(x=>x.grant.id===id);
    assert.ok(expectedGrant && token_hash===hashToken(expectedGrant.accessToken));
    assert.ok(!secrets.includes(token_hash));
  }
  for (const t of ["email_identities","phone_identities","password_credentials","device_sessions","refresh_tokens","pending_registrations","wechat_identities","wechat_accounts"]) {
    assert.equal((await p.query("select count(*)::int as total from "+t)).rows[0].total,0);
  }
  // Even a previously issued grant to a non-approved legacy login cannot survive
  // the switch into private mode. No login identity or token is sent elsewhere.
  const legacyUser=randomUUID();
  await p.query("insert into users(id) values ($1)",[legacyUser]);
  const unapproved=await new PersonalAgentGrantService().create({userId:legacyUser,client:"muse",label:"fixture-old",scopes:["wardrobe:read"]});
  secrets.push(unapproved.accessToken);
  await action(ui,unapproved.accessToken,"getConnectionStatus",{},401);
  await action(raw,unapproved.accessToken,"getConnectionStatus",{},401);
  await p.query("delete from users where id=$1",[legacyUser]);
  await call("POST","/api/agent/grants",a.accessToken,{client:"dot",label:"escalation",scopes:scopeAll.split(",")},404);
  await call("GET","/api/agent/grants",a.accessToken,undefined,404);
  await call("DELETE","/api/agent/grants/"+a.grant.id,a.accessToken,undefined,404);
  await action(ui,a.accessToken.replace("wdr_personal_","wdr_muse_"),"getConnectionStatus",{},401);
  const photo=await sharp({create:{width:20,height:32,channels:3,background:"#315935"}}).png().toBuffer();
  const created=(await action(raw,a.accessToken,"createGarment",{clientMutationId:randomUUID(),
    payload:{name:"Synthetic green jacket",category:"tops",subcategory:"jacket",colors:{mode:"single",primary:"绿"},seasons:["autumn"],styles:[]},
    image:{mimeType:"image/png",base64:photo.toString("base64")}})).data.entity;
  const id=created.id;
  // Two actual private host adapters with different principals/origins both
  // carry this identical owner token. No browser receives the credential.
  function bridge(mode: "muse"|"dot", token: string) {
    const origin="https://"+mode+".fixture.invalid";
    const path= mode === "muse" ? "/space/wardrobe/" : "/";
    const principal={userId:mode+"-principal",installationId:mode+"-fixture"};
    const handler=createWardrobeHost({mode, origin, apiBase:"https://api.fixture.invalid",mountPath:path,expectedPrincipal:principal,
      authenticate:async()=>principal,getGrant:async()=>token,fetchImpl:async(url:string,init:RequestInit)=>{
        const u=new URL(url);assert.equal(u.origin,"https://api.fixture.invalid");
        assert.ok(new Headers(init.headers).get("authorization")==="Bearer "+token);
        const res=await app!.inject({method:init.method as any,url:u.pathname,headers:Object.fromEntries(new Headers(init.headers)),...(init.body?{payload:String(init.body)}:{})});
        return new Response(Uint8Array.from(res.rawPayload),{status:res.statusCode,headers:res.headers as any});
      }});
    const actionUrl=origin+path+(mode==="dot"?"api/actions":"actions");
    async function request(name:string,args:Record<string,unknown>,expected=200) {
      const response=await handler(new Request(actionUrl,{method:"POST",headers:{origin,"content-type":"application/json","sec-fetch-site":"same-origin"},body:JSON.stringify({action:name,args,actionCallId:randomUUID()})}));
      assert.ok(response);assert.equal(response.status,expected);
      const body=await response.text();inspectNoLeak(body);return JSON.parse(body).data;
    }
    async function imageBytes(image:string) {
      const response=await handler(new Request(new URL(image,origin+path),{headers:{origin,"sec-fetch-site":"same-origin"}}));
      assert.ok(response);assert.equal(response.status,200);return Buffer.from(await response.arrayBuffer());
    }
    return {request,imageBytes};
  }
  const muse=bridge("muse",a.accessToken),dot=bridge("dot",a.accessToken);
  assert.equal((await muse.request("getConnectionStatus",{})).mode,"muse");
  assert.equal((await dot.request("getConnectionStatus",{})).mode,"dot");
  const dotDetail=await dot.request("getGarment",{id});
  assert.equal(dotDetail.name,"Synthetic green jacket");
  assert.equal((await muse.request("getGarment",{id})).id,id);
  const image=dotDetail.images[0];assert.ok(image);
  const imageUrl=image.originalUrl.replace("./wardrobe-assets/","/api/agent/ui/assets/");
  assert.ok(photo.equals(await muse.imageBytes(image.originalUrl)));
  assert.ok(photo.equals(await dot.imageBytes(image.originalUrl)));
  const mcpUrl="/wardrobe/mcp";
  const toolList=await call("POST",mcpUrl,readOnly.accessToken,{jsonrpc:"2.0",id:1,method:"tools/list",params:{}},200);
  assert.ok(toolList.result.tools.some((t:any)=>t.name==="list_garments") && !toolList.result.tools.some((t:any)=>t.name==="create_garment"));
  const mcp=await call("POST",mcpUrl,a.accessToken,{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"get_garment",arguments:{id}}},200);
  assert.ok(mcp.result.content.some((c:any)=>c.type==="image"));
  await call("GET",imageUrl,readOnly.accessToken,undefined,403);
  await call("GET",imageUrl,other.accessToken,undefined,404);
  await action(ui,other.accessToken,"getGarment",{id},404);
  await action(ui,readOnly.accessToken,"updateGarment",{id,expectedRevision:dotDetail.revision,clientMutationId:randomUUID(),patch:{name:"Should not write"}},403);
  await muse.request("updateGarment",{id,expectedRevision:dotDetail.revision,clientMutationId:randomUUID(),patch:{name:"Synthetic revised"}});
  assert.equal((await dot.request("getGarment",{id})).name,"Synthetic revised");
  assert.equal((await cli("revoke","fixture-b",a.grant.id)).code,"grant_not_active");
  const rotated = await Promise.all([cli("rotate","fixture-a",a.grant.id),cli("rotate","fixture-a",a.grant.id)]);
  assert.equal(rotated.filter(x=>x.ok).length,1);
  assert.equal(rotated.find(x=>!x.ok)?.code,"grant_not_active");
  const replacement=rotated.find(x=>x.ok)!.output;
  assert.ok(replacement.accessToken!==a.accessToken && replacement.owner.id===a.owner.id);
  await action(ui,a.accessToken,"getConnectionStatus",{},401);
  await muse.request("getConnectionStatus",{},401);
  await dot.request("getConnectionStatus",{},401);
  assert.equal((await bridge("muse",replacement.accessToken).request("getGarment",{id})).name,"Synthetic revised");
  assert.equal((await bridge("dot",replacement.accessToken).request("getGarment",{id})).name,"Synthetic revised");
  assert.equal((await cli("revoke","fixture-reader",readOnly.grant.id)).output.status,"revoked");
  await action(ui,readOnly.accessToken,"getConnectionStatus",{},401);
  await action(ui,replacement.accessToken,"getConnectionStatus",{});
  await action(ui,other.accessToken,"getConnectionStatus",{});
  assert.equal((await p.query("select count(*)::int AS total from personal_agent_grants where user_id=$1 and revoked_at is null",[a.owner.id])).rows[0].total,1);
  const events=(await p.query("select event_type, metadata,redacted from account_security_events")).rows;
  assert.ok(events.every(event=>event.redacted && event.metadata.source==="server-cli"));
  assert.equal(events.filter(x=>x.event_type==="agent_admin.owner_created").length,3);
  assert.equal(events.filter(x=>x.event_type==="agent_admin.grant_rotated").length,1);
  assert.equal(events.filter(x=>x.event_type==="agent_admin.grant_revoked").length,1);
  inspectNoLeak(events);inspectNoLeak(redactSensitiveLogValue("https://test.invalid/path?token="+a.accessToken));
  console.log("PASS: private mode; actual CLI approve/list/rotate/revoke; concurrent duplicate and rotate; no accounts or plaintext; Muse+Dot shared DB; image bytes/MCP; scope and owner isolation; revocation; redacted audit");
} catch (error) {
  // Never output full assertion objects or subprocess results, which may include tokens.
  console.error(error instanceof Error ? error.message.replace(/wdr_(muse|dot|personal)_[A-Za-z0-9_-]+/g,"[REDACTED]") : "test failed");
  process.exitCode=1;
} finally {
  await app?.close();
  await closeDatabase();
  await rm(root,{recursive:true,force:true});
}
