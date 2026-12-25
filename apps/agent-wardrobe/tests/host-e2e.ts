// Run only against a disposable, fully migrated loopback PostgreSQL test DB:
// npm --prefix apps/agent-wardrobe run build:muse
// WARDROBE_AGENT_TEST_DATABASE_URL=postgresql://...@127.0.0.1:<port>/wardrobe_agent_test node --import tsx apps/agent-wardrobe/tests/host-e2e.ts
// This harness substitutes local TLS/session ingress for Muse, not its API or web UI.
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { chromium, type Page, type Browser } from "playwright";
import Fastify from "fastify";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import sharp from "sharp";
import * as schema from "../../../services/wardrobe-api/src/db/schema.js";
import { PersonalAgentGrantService } from "../../../services/wardrobe-api/src/agent/grants.js";
import { WorkspaceCommandService } from "../../../services/wardrobe-api/src/workspace/command-service.js";
import { WorkspaceQueryService } from "../../../services/wardrobe-api/src/workspace/query-service.js";
import { AssetService } from "../../../services/wardrobe-api/src/assets/service.js";
import { LocalFileStorageProvider } from "../../../services/wardrobe-api/src/storage/local-file-storage.js";
import { registerPersonalAgentRoutes } from "../../../services/wardrobe-api/src/agent/routes.js";
import { createWardrobeHost } from "../host/wardrobe-host.mjs";

async function main() {
  const connectionString = process.env.WARDROBE_AGENT_TEST_DATABASE_URL;
  if (!connectionString) throw new Error("Set WARDROBE_AGENT_TEST_DATABASE_URL to disposable loopback wardrobe_agent_test");
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.pathname !== "/wardrobe_agent_test" || url.search || url.hash || !url.port || Number(url.port) === 5432) {
    throw new Error("Run only on a disposable local wardrobe_agent_test instance on a non-default port");
  }
  const pool = new Pool({ connectionString, max: 8 });
  const db = drizzle(pool, { schema });
  const grants = new PersonalAgentGrantService(db);
  const tmp = await mkdtemp(join(tmpdir(), "wardora-host-e2e-"));
  const servers: Server[] = [];
  const userA = randomUUID(), userB = randomUUID();
  const api = Fastify({ logger: false });
  let browser: Browser | undefined;
  const cert = join(tmp,"cert.pem"), key = join(tmp,"key.pem");
  const sessions = new Map<string,{userId:string; installationId:string}>();
  const secretTokens: string[] = [];
  const browserErrors: string[] = [];
  const leakage: string[] = [];
  // Scan actual byte bodies at the TLS response, including static assets.
  function auditResponse(body:Buffer) {
    if(secretTokens.some(token=>body.includes(token))) leakage.push("Credential in browser response");
  }
  const renderDir = resolve(import.meta.dirname, "../dist/muse");
  const EP = "/api/agent/actions";
  try {
    await pool.query("select ui_result from personal_agent_mutations limit 0");
    await pool.query("insert into users (id) values ($1), ($2)", [userA,userB]);
    const grantA = await grants.create({ userId:userA, client:"muse", label:"E2E fixture A", scopes:["wardrobe:read","wardrobe:write","images:read"] });
    const grantB = await grants.create({ userId:userB, client:"muse", label:"E2E fixture B", scopes:["wardrobe:read","wardrobe:write","images:read"] });
    secretTokens.push(grantA.accessToken, grantB.accessToken);
    const assets = new AssetService(new LocalFileStorageProvider(join(tmp,"assets"), 16*1024*1024), db);
    registerPersonalAgentRoutes(api,grants,{ authenticate: async()=>{throw new Error("No account session route in test");} } as never,new WorkspaceQueryService(db),new WorkspaceCommandService(db),assets);
    const apiAddress = await api.listen({ host:"127.0.0.1",port:0 });
    execFileSync("openssl",["req","-new","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=localhost","-keyout",key,"-out",cert],{stdio:"ignore"});
    const tls = { key:await readFile(key),cert:await readFile(cert) };
    // Each installation has a fixed trusted owner and one server-only grant.
    async function host(token:string,userId:string) {
      const principal={userId,installationId:randomUUID()};
      const cookie=randomBytes(24).toString("hex");
      sessions.set(cookie,principal);
      const server=createServer(tls);
      servers.push(server);
      await new Promise<void>((r)=>server.listen(0,"127.0.0.1",r));
      const origin="https://127.0.0.1:"+(server.address() as AddressInfo).port;
      const mountPath="/space/closet/";
      const bridge=createWardrobeHost({mode:"muse",origin,mountPath,apiBase:"https://wardora-e2e.invalid",
        expectedPrincipal:principal,
        authenticate: async(req:Request)=>sessions.get(req.headers.get("cookie")?.match(/(?:^|;\s*)fixture_session=([0-9a-f]+)/)?.[1] ?? "") ?? null,
        getGrant:async()=>token,
        fetchImpl: (async(request:URL|Request|string,init?:RequestInit)=>{
          const u=new URL(String(request));
          assert.equal(u.origin,"https://wardora-e2e.invalid");
          // Unconditionally rewrite only the configured test upstream to the
          // actual locally listening Fastify endpoint (no mock HTTP response).
          return fetch(apiAddress+u.pathname+u.search,init);
        }) as typeof fetch,
      });
      server.on("request", async(req,res)=>{
        try {
          const parsed=new URL(req.url!,origin);
          const chunks:Buffer[]=[];
          for await(const chunk of req) chunks.push(Buffer.from(chunk));
          const head=new Headers();
          for(const [name,v] of Object.entries(req.headers)) if(typeof v==="string") head.set(name,v);
          const reqObj=new Request(parsed.href,{ method:req.method,headers:head,
            ...(req.method==="POST"?{body:Buffer.concat(chunks)}:{}) });
          // The test harness also protects static resources. No client identity
          // header can bypass the cookie/session or the fixed installation.
          const session=sessions.get(head.get("cookie")?.match(/(?:^|;\s*)fixture_session=([0-9a-f]+)/)?.[1] ?? "");
          if(session!==principal){res.writeHead(403);res.end("Forbidden");return;}
          const out=await bridge(reqObj);
          if(out){
            res.writeHead(out.status,Object.fromEntries(out.headers));
            const responseBody=Buffer.from(await out.arrayBuffer());
            auditResponse(responseBody);
            res.end(responseBody);
            return;
          }
          if(req.method!=="GET"||!parsed.pathname.startsWith(mountPath)){res.writeHead(404);res.end();return;}
          const path=parsed.pathname.slice(mountPath.length)||"index.html";
          if(!/^[A-Za-z0-9_./-]+$/.test(path)||path.includes("..")) {res.writeHead(404);res.end();return;}
          const mime:Record<string,string>={".html":"text/html; charset=utf-8",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml"};
          const body=await readFile(join(renderDir,path));
          res.writeHead(200,{"Content-Type":mime[extname(path)]||"application/octet-stream","Cache-Control":"private,no-store"});
          auditResponse(body);
          res.end(body);
        }catch{res.writeHead(500);res.end("Fixture host failed");}
      });
      return {origin,cookie};
    }
    const hA=await host(grantA.accessToken,userA),hB=await host(grantB.accessToken,userB);
    async function upstreamAction(token:string,action:string,args:Record<string,unknown>) {
      const response=await fetch(apiAddress+EP,{method:"POST",headers:{"content-type":"application/json",authorization:`Bearer ${token}`},body:JSON.stringify({action,args})});
      assert.equal(response.status,200,`raw action ${action}: HTTP ${response.status}`);
      return (await response.json()).data;
    }
    const fixture=await sharp({create:{width:24,height:32,channels:3,background:{r:25,g:90,b:62}}}).png().toBuffer();
    async function seed(token:string,name:string) {
      const created=await upstreamAction(token,"createGarment",{clientMutationId:randomUUID(),payload:{name,category:"tops",subcategory:"jacket",colors:{mode:"single",primary:"绿"},seasons:["autumn"],styles:[]},image:{mimeType:"image/png",base64:fixture.toString("base64")}});
      return created.entity.id as string;
    }
    const aName="测试甲绿色夹克", bName="测试乙独立夹克", editedName="测试甲已保存夹克", newName="测试甲对话新增";
    const garmentId=await seed(grantA.accessToken,aName);
    const otherId=await seed(grantB.accessToken,bName);
    console.log("E2E: synthetic owners and real image ingestion ready");
    const executablePath=process.env.WARDROBE_BROWSER_EXECUTABLE ||
      (process.platform==="linux" && existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
    browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),
      args:process.platform==="linux"?["--no-sandbox","--disable-dev-shm-usage"]:[]});
    // TLS error ignored solely in these disposable localhost browser contexts.
    async function context(h:{origin:string,cookie:string}){
      const ctx=await browser!.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
      await ctx.addCookies([{name:"fixture_session",value:h.cookie,url:h.origin,httpOnly:true,secure:true,sameSite:"Strict"}]);
      return ctx;
    }
    console.log("E2E: Chromium started");
    const ctxA=await context(hA),ctxB=await context(hB);
    const pA=await ctxA.newPage(), pA2=await ctxA.newPage(), pB=await ctxB.newPage();
    function audit(p:Page,origin:string){
      p.on("pageerror",err=>browserErrors.push(err.message));
      p.on("request",req=>{
        if(!req.url().startsWith(origin+"/")) leakage.push("Unexpected remote browser URL");
        const raw=JSON.stringify({url:req.url(),headers:req.headers(),body:req.postData()});
        if(secretTokens.some(token=>raw.includes(token))) leakage.push("Credential in browser request");
        if(req.headers().authorization) leakage.push("Browser supplied Authorization");
      });

    }
    audit(pA,hA.origin);audit(pA2,hA.origin);audit(pB,hB.origin);
    async function openCloset(p:Page,origin:string,name:string) {
      await p.goto(origin+"/space/closet/");
      await p.getByRole("button",{name:"衣橱",exact:true}).click();
      await p.getByText(name,{exact:true}).waitFor({state:"visible"});
    }
    await openCloset(pA,hA.origin,aName);
    await openCloset(pA2,hA.origin,aName);
    await openCloset(pB,hB.origin,bName);
    console.log("E2E: three tabs rendered private wardrobes");
    assert.equal(await pA.getByText(bName,{exact:true}).count(),0);
    assert.equal(await pB.getByText(aName,{exact:true}).count(),0);
    const foreignRead=await pB.evaluate(async(id)=>{
      const r=await fetch("./actions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"getGarment",args:{id},actionCallId:crypto.randomUUID()})});
      return r.status;
    },garmentId);
    assert.equal(foreignRead,404);
    await pA.bringToFront();
    // Require the UI card image to have been decoded, not merely href populated.
    const ownLoaded=pA.locator('img[src*="/wardrobe-assets/"]').first();
    await ownLoaded.waitFor({state:"visible"});
    await pA.waitForFunction(()=>[...document.images].some(i=>i.src.includes("/wardrobe-assets/")&&i.complete&&i.naturalWidth>0));
    const thumbSrc=await pA.locator('img[src*="/wardrobe-assets/"]').first().getAttribute("src");
    assert.ok(thumbSrc?.includes(garmentId));
    const originalSrc=thumbSrc!.replace(/\/(thumbnail|original)$/,"/original");
    const originalBytes=await pA.evaluate(async(src)=>{
      const r=await fetch(src);
      return {status:r.status,bytes:Array.from(new Uint8Array(await r.arrayBuffer()))};
    },originalSrc);
    assert.equal(originalBytes.status,200);
    assert.equal(createHash("sha256").update(Buffer.from(originalBytes.bytes)).digest("hex"),createHash("sha256").update(fixture).digest("hex"));
    assert.equal(await pB.evaluate(async(src)=>(await fetch(src)).status,originalSrc),404);
    console.log("E2E: real original received and foreign image denied");
    await pA.getByText(aName,{exact:true}).click();
    await pA.getByRole("button",{name:"编辑",exact:true}).click();
    await pA.getByPlaceholder("输入单品名称").fill(editedName);
    const saveResponsePromise=pA.waitForResponse(r=>r.url().endsWith("/actions")&&r.request().postDataJSON()?.action==="updateGarment");
    await pA.getByRole("button",{name:"保存修改",exact:true}).click();
    const saveResponse=await saveResponsePromise;
    assert.equal(saveResponse.status(),200);
    const receipt=(await saveResponse.json()).data;
    assert.equal(receipt.item.name,editedName);
    assert.ok(receipt.item.revision>=2);
    // Save must be reflected in the original command/query endpoint and actual DB.
    assert.equal((await upstreamAction(grantA.accessToken,"getGarment",{id:garmentId})).data.payload.name,editedName);
    const sqlRow=await pool.query("select payload->>'name' as name, revision from garments where id=$1 and user_id=$2",[garmentId,userA]);
    assert.equal(sqlRow.rows[0].name,editedName);
    console.log("E2E: UI write verified in database");
    await pA2.bringToFront();
    await pA2.getByText(editedName,{exact:true}).waitFor({state:"visible",timeout:15000});
    // Simulate a real authenticated Agent ingestion (old raw domain route);
    // while the tab remains visibly open it should poll and refresh itself.
    const ts=Date.now();
    const newId=await seed(grantA.accessToken,newName);
    assert.notEqual(newId,garmentId);
    await pA2.getByText(newName,{exact:true}).waitFor({state:"visible",timeout:15000});
    const refreshMs=Date.now()-ts;
    console.log("E2E: second tab and agent ingestion polling verified");
    // Repeat request body from UI exactly. Ignores actionCallId for idempotency.
    const prior=saveResponse.request().postDataJSON();
    const replay=await pA2.evaluate(async(x)=>{
      const r=await fetch("./actions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...x,actionCallId:crypto.randomUUID()})});
      return {status:r.status,result:await r.json()};
    },prior);
    assert.equal(replay.status,200);
    assert.deepEqual(replay.result.data,receipt);
    assert.equal((await pool.query("select revision from garments where id=$1",[garmentId])).rows[0].revision,receipt.item.revision);
    await pB.bringToFront();
    assert.equal(await pB.getByText(newName,{exact:true}).count(),0);
    assert.equal(await pB.getByText(editedName,{exact:true}).count(),0);
    assert.ok(await pB.getByText(bName,{exact:true}).isVisible());
    const crossWrite=await pB.evaluate(async(replayed)=>{
      const r=await fetch("./actions",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...replayed,actionCallId:crypto.randomUUID()})}); return r.status;
    },prior);
    assert.equal(crossWrite,404);
    await pB.getByRole("button",{name:"搭配",exact:true}).click();
    await pB.getByText("还没有收藏搭配",{exact:true}).waitFor({state:"visible"});
    await pB.getByRole("tab",{name:"打包",exact:true}).click();
    await pB.getByText("还没有行程打包清单",{exact:true}).waitFor({state:"visible"});
    await pB.getByRole("button",{name:"种草",exact:true}).click();
    await pB.getByText("种草列表是空的",{exact:true}).waitFor({state:"visible"});
    await pB.getByRole("button",{name:"今日",exact:true}).click();
    await pB.getByText("今天还没有穿搭计划",{exact:true}).waitFor({state:"visible"});
    // Ensure all four tab entry points returned successful backend actions.
    await pB.getByRole("button",{name:"衣橱",exact:true}).click();
    await pB.getByRole("button",{name:"设置",exact:true}).click();
    await pB.getByText("已连接",{exact:true}).waitFor({state:"visible"});
    console.log("E2E: saved outfits, packing, wishlist, today and connection rendered");
    for(const p of [pA,pA2,pB]){
      const storage=await p.evaluate(()=>JSON.stringify({local:Object.entries(localStorage),session:Object.entries(sessionStorage),cookie:document.cookie,html:document.documentElement.outerHTML}));
      assert.ok(!secretTokens.some(token=>storage.includes(token)),"Browser stored or rendered upstream credentials");
    }

    assert.deepEqual(leakage,[]);
    assert.deepEqual(browserErrors,[]);
    console.log(JSON.stringify({pass:true,test:"dist/muse, TLS/host, HTTP, PostgreSQL and file storage",owners:2,tabs:3,actualUiWrite:true,originalImageSha256Match:true,ownerIsolation:true,writeReplay:true,pollRefreshMs:refreshMs,foreignRead,crossWrite,credentialLeaks:0,browserErrors:0}));
  } catch(error) {
    // Print the failing assertion/locator before cleanup in case the browser exits uncleanly.
    console.error("E2E assertion:", error instanceof Error?error.message:"unknown");
    throw error;
  }finally{
    await browser?.close();
    await Promise.all(servers.map(s=>new Promise<void>(r=>{s.close(()=>r()); s.closeAllConnections();})));
    await api.close();
    try{await pool.query("delete from users where id=any($1::uuid[])",[[userA,userB]]);}
    finally{await pool.end();await rm(tmp,{recursive:true,force:true});}
  }
}
main().catch(e=>{console.error("host-e2e failed:",e instanceof Error ? e.message:"unknown");process.exitCode=1;});
