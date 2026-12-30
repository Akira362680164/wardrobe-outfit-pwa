import { randomUUID, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import Fastify from "fastify";
import sharp from "sharp";
import * as dbSchema from "../src/db/schema.js";
import { PersonalAgentGrantService } from "../src/agent/grants.js";
import { registerPersonalAgentRoutes } from "../src/agent/routes.js";
import { WorkspaceCommandService } from "../src/workspace/command-service.js";
import { WorkspaceQueryService, type WorkspaceResource } from "../src/workspace/query-service.js";
import { LocalFileStorageProvider } from "../src/storage/local-file-storage.js";
import { AssetService } from "../src/assets/service.js";

// Deliberately refuses non-loopback and non-test DBs. Apply all migrations to a
// fresh local Postgres instance before executing. No production secrets or accounts.
const url = new URL(process.env.WARDROBE_AGENT_TEST_DATABASE_URL ?? "");
if (!["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !["/wardrobe_agent_test", "/wardrobe_test"].includes(url.pathname) ||
    url.search !== "") throw new Error("An isolated local agent test database is required");
const pool = new Pool({ connectionString: url.toString(), max: 10 });
const db = drizzle(pool, { schema: dbSchema });
const grants = new PersonalAgentGrantService(db);
const command = new WorkspaceCommandService(db);
const query = new WorkspaceQueryService(db);
const app = Fastify();
const tmp = mkdtempSync(join(tmpdir(), "wardrobe-agent-ui-"));
const assets = new AssetService(new LocalFileStorageProvider(tmp, 15*1024*1024), db);
const owners = [randomUUID(), randomUUID(), randomUUID()];
const [userId, otherUserId, disabledUserId] = owners;
let bearer = "", readOnlyBearer = "", writeNoImageBearer = "", otherBearer = "", revokedBearer = "", disabledBearer = "";
const date = "2099-05-12";
const mutationId = () => `ui-${randomUUID()}`;
const basic = { name: "合成开衫", category: "outerwear", colors: { mode: "single", primary: "绿" }, seasons: ["autumn"], styles: [], status: "active", wornDates: [] };
let garmentA: any, garmentB: any, foreignGarment: any, location: any, outfit: any, wish: any, trip: any, secondaryAssetId = "", originalAssetId = "", photo: Buffer;
const itemId = "synthetic-packing-item";
const deviceId = "synthetic-test-device";
const seed = async (resource: WorkspaceResource, payload: Record<string, unknown>, owner = userId) => {
  const result = await command.create({ resource, userId: owner, deviceId, command: { clientMutationId: randomUUID(), payload, assetMutations: [] } });
  if (!result.entity) throw new Error("Seed failed: " + resource);
  return result.entity;
};
const usingMcp=process.env.WARDROBE_UI_TEST_TRANSPORT==="mcp";
async function native(action:string,args:Record<string,unknown>={},token=bearer) {
  return app.inject({method:"POST",url:"/wardrobe/mcp",headers:{authorization:token},payload:{jsonrpc:"2.0",id:randomUUID(),method:"tools/call",params:{name:action,arguments:args}}});
}
async function call(action: string, args: Record<string, unknown> = {}, token = bearer, path = "/api/agent/ui/actions") {
  if(usingMcp&&path==="/api/agent/ui/actions") {
    const response=await native(action,args,token);
    if(response.statusCode===401) return {statusCode:401,headers:response.headers,body:response.body,json:()=>({error:{code:"not_connected"}})};
    // MCP tool errors travel as HTTP 200 + isError; assert that contract explicitly
    // before adapting for the same HTTP-domain assertions used by all 28 actions.
    expect(response.statusCode).toBe(200);
    const result=response.json().result,body=result.structuredContent;
    expect(result.isError).toBe("error" in body);
    expect(JSON.parse(result.content[0].text)).toEqual(body);
    const errorCode=body.error?.code;
    const status=({not_connected:403,not_found:404,revision_conflict:409,mutation_conflict:409,mutation_in_progress:409,precondition_failed:409,rate_limited:429,validation:body.error?.message.includes("操作编号")?409:400,server:500} as Record<string,number>)[errorCode]??200;
    return {statusCode:status,headers:response.headers,body:JSON.stringify(body),json:()=>body};
  }
  return app.inject({ method: "POST", url: path, headers: { authorization: token }, payload: { action, args, actionCallId: randomUUID() } });
}
async function success(action: string, args: Record<string, unknown> = {}, token = bearer) {
  const response = await call(action, args, token);
  expect(response.statusCode, `${action}: ${response.body}`).toBe(200);
  expect(response.json()).toHaveProperty("data");
  expect(response.headers["cache-control"]).toContain("no-store");
  return response.json().data;
}
async function getFail(action: string, args: Record<string, unknown>, status: number, token = bearer) {
  const response = await call(action, args, token);
  expect(response.statusCode, `${action}: ${response.body}`).toBe(status);
  expect(response.json()).toHaveProperty("error.code");
  expect(response.json()).not.toHaveProperty("data");
  return response.json().error;
}
async function rawGarment(name: string, legacyItemId: number) {
  const response = await call("createGarment", { clientMutationId: randomUUID(), payload: { ...basic, name, legacyItemId, locationId: location.id }, image: { mimeType: "image/png", base64: photo.toString("base64") } }, bearer, "/api/agent/actions");
  expect(response.statusCode).toBe(200);
  return response.json().data.entity;
}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const assetGet = (entityId: string, assetId: string, variant: string, token = bearer, kind = "garments") =>
    app.inject({ method: "GET", url: `/api/agent/ui/assets/${kind}/${entityId}/${assetId}/${variant}`, headers: { authorization: token } });

beforeAll(async () => {
  for (const id of owners) await pool.query("insert into users (id) values ($1)", [id]);
  const grant = await grants.create({ userId, client: "muse", label: "UI test", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] });
  bearer = "Bearer " + grant.accessToken;
  readOnlyBearer = "Bearer " + (await grants.create({ userId, client: "muse", label: "Read test", scopes: ["wardrobe:read"] })).accessToken;
  writeNoImageBearer = "Bearer " + (await grants.create({userId,client:"muse",label:"Text only",scopes:["wardrobe:read","wardrobe:write"]})).accessToken;
  otherBearer = "Bearer " + (await grants.create({ userId: otherUserId, client: "muse", label: "Other test", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] })).accessToken;
  const revoked = await grants.create({ userId, client: "muse", label: "Revoked", scopes: ["wardrobe:read"] });
  await grants.revoke(userId, revoked.grant.id);
  revokedBearer = "Bearer " + revoked.accessToken;
  disabledBearer = "Bearer " + (await grants.create({ userId: disabledUserId, client: "muse", label: "Disabled", scopes: ["wardrobe:read"] })).accessToken;
  await pool.query("update users set disabled_at=now() where id=$1", [disabledUserId]);
  registerPersonalAgentRoutes(app, grants, { authenticate: async () => { throw new Error("No session access"); } } as any, query, command, assets);
  location = await seed("locations", { name: "合成衣柜", sortOrder: 1 });
  photo = await sharp({ create: { width: 12, height: 8, channels: 3, background: "#00665b" } }).png().toBuffer();
  garmentA = await rawGarment("合成外套 A", 1001);
  garmentB = await rawGarment("合成外套 B", 1002);
  foreignGarment = await seed("garments", { ...basic, name: "other","legacyItemId": 1003 }, otherUserId);
  originalAssetId = garmentA.assetRefs.imageDataUrl.assetId;
  secondaryAssetId = garmentB.assetRefs.imageDataUrl.assetId;
  // Existing real domain operation attaches a second asset, sharing the canonical asset with B.
  await command.update({ resource: "garments", userId, deviceId, entityId: garmentA.id,
    command: { expectedRevision: garmentA.revision, clientMutationId: randomUUID(), payload: { ...garmentA.payload,
      referenceOutfitImages: [{ id: "test-inspiration", fieldName: "referenceOutfitImage.test-inspiration", caption: "Synthetic" }] },
      assetMutations: [{kind: "reuse", fieldName: "referenceOutfitImage.test-inspiration", assetId: secondaryAssetId}] }
  });
  outfit = await seed("outfits", { name: "合成穿搭", source: "manual", scene: "通勤", itemIds: [1001,1002], legacyItemIds: [1001,1002], itemEntityIds: [garmentA.id, garmentB.id] });
  wish = await seed("wishlist", { ...basic, name: "想买外套", status: "interested", purchased: false });
  trip = await seed("trip-plans", { title: "合成行程", type: "travel", startDate: date, endDate: "2099-05-14", locationSummary: "测试地点", packingChecklist: [{ id: itemId, source: "wardrobe", itemId: 1001, label: "合成外套 A", dateKeys: [date], checked: false }] });
}, 30_000);

afterAll(async () => {
  await app.close();
  // Remove only our random synthetic IDs. Never truncate shared tables.
  await pool.query("delete from users where id=any($1::uuid[])", [owners]);
  await pool.end();
  rmSync(tmp, { recursive: true, force: true });
});

describe("agent UI HTTP contract on real PostgreSQL", () => {
  it("projects 13 read actions with owner-scoped filters, cursors and images", async () => {
    const status = await success("getConnectionStatus");
    expect(status).toMatchObject({ mode: "muse", connected: true, scopes: ["wardrobe:read","wardrobe:write","images:read"] });
    const version = await success("getSyncVersion");
    expect(version.syncVersion).toBeGreaterThan(0);
    const page = await success("listGarments", { limit: 1 });
    expect(page).toMatchObject({ items: [expect.objectContaining({ id: expect.any(String), name: expect.any(String), images: expect.any(Array) })], total: 2, stats: { total: 2, laundry: 0, repair: 0, archived: 0 }, nextCursor: expect.any(String), syncVersion: version.syncVersion });
    const next = await success("listGarments", { cursor: page.nextCursor, limit: 1 });
    expect(next.items).toHaveLength(1);
    expect(next.items[0].id).not.toBe(page.items[0].id);
    expect(next.nextCursor).toBeNull();
    expect((await success("listGarments", { filter: { query: "合成外套 A" } })).items.map((item: any)=>item.id)).toEqual([garmentA.id]);
    const detail = await success("getGarment", { id: garmentA.id });
    expect(detail).toMatchObject({ id: garmentA.id, revision: 2, name: "合成外套 A", locationId: location.id, status: "active", colors: basic.colors, images: expect.any(Array) });
    expect(detail.images).toHaveLength(2);
    expect(detail).not.toHaveProperty("payload");
    expect(detail.images[0]).toMatchObject({ assetId: originalAssetId, isPrimary: true, thumbUrl: expect.stringContaining("./wardrobe-assets/"), originalUrl: expect.stringContaining("./wardrobe-assets/") });
    expect((await success("getGarment", { id: garmentA.id }, readOnlyBearer)).images).toEqual([]);
    expect((await success("listLocations")).items).toContainEqual(expect.objectContaining({ id: location.id, name: "合成衣柜" }));
    expect((await success("getOutfit", { id: outfit.id }))).toMatchObject({ id: outfit.id, name: "合成穿搭", source: "real_photo", itemIds: [garmentA.id, garmentB.id] });
    expect((await success("listOutfits", { source: "real_photo" })).items).toHaveLength(1);
    expect((await success("listPlans", { month: "2099-05" }))).toMatchObject({ month: "2099-05", items: [], syncVersion: expect.any(Number) });
    expect((await success("getToday", { date }))).toMatchObject({ date, primary: null, backups: [], worn: null, syncVersion: expect.any(Number) });
    expect((await success("listPackingLists")).items).toContainEqual(expect.objectContaining({ tripSlug: trip.id, title: "合成行程" }));
    expect((await success("getPackingList", { tripSlug: trip.id })).items).toContainEqual(expect.objectContaining({ id: itemId, garmentId: garmentA.id, checked: false }));
    expect((await success("listWishlist", { filter: {status: "interested"} })).items).toContainEqual(expect.objectContaining({ id: wish.id }));
    expect(await success("getWishlistItem", { id: wish.id })).toMatchObject({ id: wish.id, status: "interested", images: [] });
    expect((await success("getSyncVersion")).syncVersion).toBe(version.syncVersion); // stable snapshot before/after paging

  });

  it("serves actual bytes and rejects cross-owner, mismatched and unauthorized image access", async () => {
    const original = await assetGet(garmentA.id, originalAssetId, "original");
    expect(original.statusCode, original.body).toBe(200);
    expect(hash(original.rawPayload)).toBe(hash(photo));
    expect(original.headers["cache-control"]).toContain("no-store");
    const thumbnail = await assetGet(garmentA.id, originalAssetId, "thumbnail");
    expect(thumbnail.statusCode).toBe(200);
    expect(thumbnail.headers["content-type"]).toContain("image/webp");
    expect(hash(thumbnail.rawPayload)).not.toBe(hash(photo));
    expect((await assetGet(garmentA.id, originalAssetId, "original", otherBearer)).statusCode).toBe(404);
    expect((await assetGet(garmentA.id, originalAssetId, "original", readOnlyBearer)).statusCode).toBe(403);
    expect((await assetGet(garmentB.id, originalAssetId, "original")).statusCode).toBe(404);
    expect((await assetGet(garmentA.id, originalAssetId, "original", bearer, "profiles")).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("requires auth and scopes; never lets foreign IDs or client userId override the owner", async () => {
    await getFail("getSyncVersion", {}, 401, "");
    await getFail("getSyncVersion", {}, 401, revokedBearer);
    await getFail("getSyncVersion", {}, 401, disabledBearer);
    await getFail("getGarment", { id: garmentA.id }, 404, otherBearer);
    await getFail("getGarment", { id: foreignGarment.id }, 404);
    await getFail("updateGarment", { id: garmentA.id, expectedRevision: 2, clientMutationId: mutationId(), patch: { name: "No" }}, 403, readOnlyBearer);
    await getFail("updateGarment", { id: foreignGarment.id, expectedRevision: 1, clientMutationId: mutationId(), patch: { name: "No" }}, 404);
    const spoof = await call("getGarment", { id: foreignGarment.id, userId: otherUserId });
    expect(spoof.statusCode).toBeGreaterThanOrEqual(400);
    await getFail("updateGarment", { id: garmentA.id, expectedRevision: 2, clientMutationId: mutationId(), patch: { userId: otherUserId }}, 400);
  });

  it("updates garments, persists receipts, rejects replay mismatch and concurrent stale revisions", async () => {
    const args = { id: garmentA.id, expectedRevision: 2, clientMutationId: mutationId(), patch: { name: "合成外套 A 编辑", status: "laundry" } };
    const update = await success("updateGarment", args);
    expect(update.item).toMatchObject({ id: garmentA.id, name: "合成外套 A 编辑", revision: 3, status: "laundry" });
    expect(await success("updateGarment", args)).toEqual(update);
    const alternate=usingMcp?await app.inject({method:"POST",url:"/api/agent/ui/actions",headers:{authorization:bearer},payload:{action:"updateGarment",args}}):await native("updateGarment",args);
    const echoed=usingMcp?alternate.json().data:alternate.json().result.structuredContent.data;
    expect(alternate.statusCode).toBe(200);expect(echoed).toEqual(update);

    await getFail("updateGarment", { ...args, patch: { name: "异体" } }, 409);
    const revisionError = await getFail("updateGarment", { ...args, clientMutationId: mutationId() }, 409);
    expect(revisionError.code).toBe("revision_conflict");
    expect(revisionError.current).toMatchObject({ id: garmentA.id, revision: 3 });
    expect(revisionError.current).not.toHaveProperty("payload");
    const concurrent = await Promise.all(["first", "second"].map(notes => call("updateGarment", { id: garmentA.id, expectedRevision: 3, clientMutationId: mutationId(), patch: {notes} })));
    expect(concurrent.map(r=>r.statusCode).sort()).toEqual([200,409]);
    const persisted = await success("getGarment", {id:garmentA.id});
    expect(persisted.revision).toBe(4);
    expect((await query.detail({resource:"garments",userId,id:garmentA.id})).data.payload.notes).toBe(persisted.notes);
  });

  it("rolls back a real first domain write and its receipt when a later step throws, then safely retries", async () => {
    const identity = await grants.authenticate(bearer);
    expect(identity).not.toBeNull();
    if (!identity) throw new Error("Missing identity");
    const clientId = mutationId();
    const payload = { name: "Transaction rollback probe", sortOrder: 99 };
    const countBefore = Number((await pool.query("select count(*) from locations where user_id=$1", [userId])).rows[0].count);
    const receiptsBefore = Number((await pool.query("select count(*) from personal_agent_mutations where grant_id=$1", [identity.id])).rows[0].count);
    const revisionBefore = await query.serverRevision(userId);
    const args = { payload, clientMutationId: clientId };
    let firstEntityId = "";
    await expect(grants.uiWrite(identity, "testCompound", args, clientId, async (tx, _scopes, stepId) => {
      const result = await new WorkspaceCommandService(tx).create({ resource: "locations", userId, deviceId, command: { clientMutationId: stepId("create"), payload, assetMutations: [] } });
      expect(result.status).toBe("committed");
      firstEntityId = result.entity!.id;
      const readInside = await new WorkspaceQueryService(tx).detail({ resource: "locations", userId, id: firstEntityId });
      expect(readInside.data.payload.name).toBe(payload.name);
      throw new Error("synthetic second step failure");
    })).rejects.toThrow("synthetic second step failure");
    expect(firstEntityId).not.toBe("");
    expect((await pool.query("select count(*) from locations where user_id=$1", [userId])).rows[0].count).toBe(String(countBefore));
    expect((await pool.query("select count(*) from personal_agent_mutations where grant_id=$1", [identity.id])).rows[0].count).toBe(String(receiptsBefore));
    expect(await query.serverRevision(userId)).toBe(revisionBefore);
    const replayable = await grants.uiWrite(identity, "testCompound", args, clientId, async (tx, _scopes, stepId) => {
      return new WorkspaceCommandService(tx).create({ resource: "locations", userId, deviceId, command: { clientMutationId: stepId("create"), payload, assetMutations: [] } });
    });
    expect(replayable).toMatchObject({ status: "committed", entity: { payload } });
    expect((await pool.query("select count(*) from locations where user_id=$1", [userId])).rows[0].count).toBe(String(countBefore + 1));
    expect((await pool.query("select count(*) from personal_agent_mutations where grant_id=$1", [identity.id])).rows[0].count).toBe(String(receiptsBefore + 1));
    // Exact replay must not enter the callback at all.
    expect(await grants.uiWrite(identity, "testCompound", args, clientId, async () => { throw new Error("Unexpected replay callback"); })).toEqual(replayable);
  });

  it("sets a primary image and deletes only its binding, preserving shared asset ownership", async () => {
    const current = await success("getGarment", { id: garmentA.id });
    const set = await success("setPrimaryImage", { garmentId: garmentA.id, assetId: secondaryAssetId, expectedRevision: current.revision, clientMutationId: mutationId() });
    expect(set.item.images[0]).toMatchObject({ assetId: secondaryAssetId, isPrimary: true });
    expect((await success("getGarment",{id:garmentA.id})).images[0].assetId).toBe(secondaryAssetId);
    const del = await success("deleteGarmentImage", { garmentId: garmentA.id, assetId: secondaryAssetId, expectedRevision: set.item.revision, clientMutationId: mutationId() });
    expect(del.item.images).toHaveLength(1);
    expect(del.item.images[0]).toMatchObject({ assetId: originalAssetId, isPrimary: true });
    expect((await assetGet(garmentA.id,secondaryAssetId,"original")).statusCode).toBe(404);
    expect((await assetGet(garmentB.id,secondaryAssetId,"original")).statusCode).toBe(200);
  });

  it("adopts recommendation, promotes backup transactionally, wears/unwears, removes, and rolls back invalid promotion", async () => {
    const first = await success("adoptRecommendation", { date, title: "今晚", itemIds: [garmentA.id], clientMutationId: mutationId() });
    expect(first.plan).toMatchObject({ date, role: "primary", status: "planned", itemIds: [garmentA.id] });
    const before = await success("getSyncVersion");
    const invalid = await call("adoptRecommendation", { date,title:"foreign",itemIds:[foreignGarment.id],clientMutationId:mutationId() });
    expect(invalid.statusCode).toBeGreaterThanOrEqual(400);
    expect((await success("getSyncVersion")).syncVersion).toBe(before.syncVersion);
    expect((await success("getToday",{date})).primary.id).toBe(first.plan.id);
    const second = await success("adoptRecommendation", { date,title:"备选搭配",itemIds:[garmentB.id],clientMutationId:mutationId() });
    const today = await success("getToday",{date});
    expect(today.primary.id).toBe(second.plan.id);
    expect(today.backups).toContainEqual(expect.objectContaining({id:first.plan.id}));
    const backup = today.backups.find((x:any)=>x.id===first.plan.id);
    const swapped = await success("swapBackup", {date,backupPlanId:first.plan.id,expectedRevision:backup.revision,clientMutationId:mutationId()});
    expect(swapped.primary.id).toBe(first.plan.id);
    const worn = await success("markWorn", {date,planId:swapped.primary.id,expectedRevision:swapped.primary.revision,clientMutationId:mutationId()});
    expect(worn.plan.status).toBe("worn");
    expect((await success("getGarment",{id:garmentA.id})).wornDates).toContain(date);
    const canceled = await success("cancelWorn", {date,planId:worn.plan.id,expectedRevision:worn.plan.revision,clientMutationId:mutationId()});
    expect(canceled.plan.status).toBe("planned");
    expect((await success("getGarment",{id:garmentA.id})).wornDates).not.toContain(date);
    expect(await success("removePlan",{planId:canceled.plan.id,expectedRevision:canceled.plan.revision,clientMutationId:mutationId()})).toMatchObject({deletedId:canceled.plan.id});
    expect((await success("listPlans",{month:"2099-05"})).items.map((x:any)=>x.id)).not.toContain(canceled.plan.id);
  });

  it("wears and cancels a saved-outfit plan, including constituent garments' canonical wear dates", async () => {
    const outfitDate = "2099-05-15";
    const fixturePlan = await success("adoptRecommendation", { date: outfitDate, title: "保存搭配", outfitId: outfit.id, itemIds: [garmentA.id, garmentB.id], clientMutationId: mutationId() });
    expect(fixturePlan.plan).toMatchObject({ date: outfitDate, outfitId: outfit.id, itemIds: [garmentA.id, garmentB.id], role: "primary" });
    const worn = await success("markWorn", { date: outfitDate, planId: fixturePlan.plan.id, expectedRevision: fixturePlan.plan.revision, clientMutationId: mutationId() });
    expect(worn.plan.status).toBe("worn");
    for (const garment of [garmentA, garmentB]) {
      expect((await success("getGarment", { id: garment.id })).wornDates).toContain(outfitDate);
    }
    const canceled = await success("cancelWorn", { date: outfitDate, planId: worn.plan.id, expectedRevision: worn.plan.revision, clientMutationId: mutationId() });
    expect(canceled.plan.status).toBe("planned");
    for (const garment of [garmentA, garmentB]) {
      expect((await success("getGarment", { id: garment.id })).wornDates).not.toContain(outfitDate);
    }
  });

  it("toggles checklist, updates outfit, converts wishlist once and deletes records", async () => {
    const packing = await success("togglePackingItem",{tripSlug:trip.id,itemId,checked:true,expectedRevision:trip.revision,clientMutationId:mutationId()});
    expect(packing.list.items[0].checked).toBe(true);
    expect((await success("getPackingList",{tripSlug:trip.id})).items[0].checked).toBe(true);
    const currentOutfit = await success("getOutfit", { id: outfit.id });
    const updatedOutfit = await success("updateOutfit",{id:outfit.id,expectedRevision:currentOutfit.revision,patch:{name:"合成改名",scene:"出行"},clientMutationId:mutationId()});
    expect(updatedOutfit.item).toMatchObject({name:"合成改名",scene:"出行"});
    expect(await success("deleteOutfit",{id:outfit.id,expectedRevision:updatedOutfit.item.revision,clientMutationId:mutationId()})).toMatchObject({deletedId:outfit.id});
    await getFail("getOutfit",{id:outfit.id},404);
    const updatedWish = await success("updateWishlistItem",{id:wish.id,expectedRevision:wish.revision,patch:{name:"新种草",price:70},clientMutationId:mutationId()});
    expect(updatedWish.item).toMatchObject({name:"新种草",price:70});
    const purchase = {id:wish.id,expectedRevision:updatedWish.item.revision,status:"purchased",clientMutationId:mutationId()};
    const bought = await success("setWishlistStatus",purchase);
    expect(bought.item).toMatchObject({status:"purchased",convertedGarmentId:expect.any(String)});
    expect(bought.createdGarment.id).toBe(bought.item.convertedGarmentId);
    expect(await success("setWishlistStatus",purchase)).toEqual(bought);
    expect((await success("listGarments")).items.filter((x:any)=>x.id===bought.createdGarment.id)).toHaveLength(1);
    expect(await success("deleteWishlistItem",{id:wish.id,expectedRevision:bought.item.revision,clientMutationId:mutationId()})).toMatchObject({deletedId:wish.id});
    await getFail("getWishlistItem",{id:wish.id},404);
    const current = await success("getGarment",{id:garmentB.id});
    expect(await success("deleteGarment",{id:garmentB.id,expectedRevision:current.revision,clientMutationId:mutationId()})).toMatchObject({deletedId:garmentB.id});
    await getFail("getGarment",{id:garmentB.id},404);
  });
  it("discovers scope-filtered native schemas and streams integrity-checked image chunks", async () => {
    const catalog=async(token:string)=> (await app.inject({method:"POST",url:"/wardrobe/mcp",headers:{authorization:token},payload:{jsonrpc:"2.0",id:1,method:"tools/list"}})).json().result.tools;
    const full=await catalog(bearer),readonly=await catalog(readOnlyBearer);
    expect(full).toHaveLength(46);expect(readonly).toHaveLength(18);
    const textOnly=await catalog(writeNoImageBearer);expect(textOnly).toHaveLength(41);
    expect(textOnly.some((x:any)=>x.name==="updateGarment")).toBe(true);
    expect(textOnly.some((x:any)=>["createOutfit","updateOutfit","createWishlistItem","deletePackingList","listWeatherOverrides"].includes(x.name))).toBe(true);
    expect(textOnly.some((x:any)=>["getWardrobeImage","setPrimaryImage","deleteGarmentImage","appendGarmentImage","updateImageProvenance"].includes(x.name))).toBe(false);

    expect(new Set(full.map((x:any)=>x.name)).size).toBe(46);
    expect(full.find((x:any)=>x.name==="setWeatherLocation").annotations.readOnlyHint).toBe(false);
    expect(readonly.find((x:any)=>x.name==="searchWeatherLocations").annotations.readOnlyHint).toBe(true);
    expect(readonly.some((x:any)=>x.name==="setWeatherLocation")).toBe(false);
    expect(readonly.some((x:any)=>x.name==="updateGarment"||x.name==="getWardrobeImage")).toBe(false);
    const update=full.find((x:any)=>x.name==="updateGarment");
    expect(update.inputSchema.required).toEqual(["id","expectedRevision","clientMutationId","patch"]);
    expect(update.inputSchema.additionalProperties).toBe(false);
    expect(update.inputSchema.properties.clientMutationId.maxLength).toBe(160);
    expect(full.find((x:any)=>x.name==="getWardrobeImage").annotations.readOnlyHint).toBe(true);
    const invalid=await native("getSyncVersion",{userId:otherUserId});expect(invalid.json().result).toMatchObject({isError:true,structuredContent:{error:{code:"validation"}}});
    const img={resource:"garments",entityId:garmentA.id,assetId:originalAssetId};
    const original=await native("getWardrobeImage",{...img,variant:"original"});
    expect(original.statusCode).toBe(200);
    const result=original.json().result;
    expect(result.isError).toBe(false);
    expect(result.content[1]).toMatchObject({type:"image",mimeType:"image/png"});
    expect(Buffer.from(result.structuredContent.data.base64,"base64").equals(photo)).toBe(true);
    expect(result.structuredContent.data).toMatchObject({sha256:hash(photo),chunkSha256:hash(photo),nextOffset:null,totalBytes:photo.length});
    const thumb=(await native("getWardrobeImage",img)).json().result.structuredContent.data;
    expect(thumb.variant).toBe("thumbnail");expect(thumb.mimeType).toBe("image/webp");
    for(const [token,args,code] of [
      [otherBearer,img,"not_found"],[readOnlyBearer,img,"not_connected"],[bearer,{...img,entityId:garmentB.id},"not_found"],
      [bearer,{...img,variant:"original",offset:1},"validation"],[bearer,{...img,expectedSha256:"0".repeat(64)},"revision_conflict"],
    ] as const) {
      const wrong=await native("getWardrobeImage",args,token);
      expect(wrong.json().result).toMatchObject({isError:true,structuredContent:{error:{code}}});
    }
    const big=await sharp(randomBytes(1100*1000*3),{raw:{width:1100,height:1000,channels:3}}).png({compressionLevel:0}).toBuffer();
    const bigRow=(await call("createGarment",{clientMutationId:randomUUID(),payload:{...basic,name:"chunk fixture"},image:{mimeType:"image/png",base64:big.toString("base64")}},bearer,"/api/agent/actions")).json().data.entity;
    const bigId=bigRow.assetRefs.imageDataUrl.assetId;
    const base={resource:"garments",entityId:bigRow.id,assetId:bigId,variant:"original"};
    const collected:Buffer[]=[];let offset:number|null=0;let count=0;
    do {
      const rr=await native("getWardrobeImage",{...base,offset,...(offset?{expectedSha256:hash(big)}:{})});
      expect(rr.rawPayload.byteLength).toBeLessThan(10*1024*1024);
      const m=rr.json().result;expect(m.isError).toBe(false);
      expect(m.content).toHaveLength(1); // partial image bytes never presented as complete native image
      const data=m.structuredContent.data,buf=Buffer.from(data.base64,"base64");
      expect(data.sha256).toBe(hash(big));expect(data.chunkSha256).toBe(hash(buf));
      expect(buf.length).toBeLessThanOrEqual(1024*1024);expect(data.offset).toBe(offset);
      expect(data.totalBytes).toBe(big.length);
      collected.push(buf);offset=data.nextOffset;count++;
    }while(offset!==null);
    expect(count).toBeGreaterThan(2);expect(Buffer.concat(collected).equals(big)).toBe(true);
    // Corrupt only our disposable fixture's original bytes and verify the server
    // rejects rather than returning allegedly valid chunks.
    const list=readdirSync(tmp,{recursive:true,withFileTypes:true});
    const file=list.filter(e=>e.isFile()).map(e=>join(e.parentPath??e.path,e.name)).find(f=>readFileSync(f).equals(big));
    expect(file).toBeTruthy();const altered=Buffer.from(big);altered[0]^=1;
    try {
      writeFileSync(file!,altered);
      const rr=await native("getWardrobeImage",base);
      expect(rr.json().result).toMatchObject({isError:true,structuredContent:{error:{code:"server"}}});
    }finally{writeFileSync(file!,big);}
    // Remove the synthetic wardrobe record so the existing CRUD counts remain stable.
    await success("deleteGarment",{id:bigRow.id,expectedRevision:bigRow.revision,clientMutationId:mutationId()});
  });


  it("writes verified optional measurements across legacy create and UI transport, preserves old-client edits, and clears explicitly",async()=>{
    const name="合成尺寸验证";
    const official={sizeLabel:"M",productCode:"SYNTHETIC-COAT",source:{kind:"official_garment_chart",url:"https://brand.example.invalid/product/measurements"},dimensionsCm:{garmentLength:98.5,chestFlatWidth:58,shoulderWidth:44}};
    const measured={source:{kind:"owner_measured",notes:"衣物平铺实测"},dimensionsCm:{garmentLength:97.25,chestFlatWidth:57}};
    const input={...basic,category:"tops",subcategory:"trench_coat",name,locationId:location.id};
    const invalid={...official,sizeLabel:undefined};
    const priorVersion=await success("getSyncVersion");
    const denied=await call("createGarment",{clientMutationId:randomUUID(),payload:{...input,measurements:invalid}},bearer,"/api/agent/actions");
    expect(denied.statusCode).toBe(422);
    expect((await success("getSyncVersion")).syncVersion).toBe(priorVersion.syncVersion);
    // The legacy MCP ingestion API still uses its existing raw payload and
    // is authorized by bearer; the updated projection reads the same row.
    const mutation=randomUUID();
    const createArgs={clientMutationId:mutation,payload:{...input,measurements:official}};
    const created=await native("create_garment",createArgs);
    expect(created.statusCode).toBe(200);
    const entity=created.json().result.structuredContent.entity;
    expect(entity.payload.measurements).toEqual(official);
    expect((await native("create_garment",createArgs)).json().result.structuredContent.entity.id).toBe(entity.id);
    let garment=await success("getGarment",{id:entity.id});
    expect(garment.measurements).toEqual(official);
    expect((await success("listGarments",{filter:{query:name}})).items[0].measurements).toEqual(official);
    expect((await success("getGarment",{id:entity.id},readOnlyBearer)).measurements).toEqual(official);
    await getFail("getGarment",{id:entity.id},404,otherBearer);
    await getFail("updateGarment",{id:entity.id,expectedRevision:garment.revision,clientMutationId:mutationId(),patch:{measurements:invalid}},400);
    await getFail("updateGarment",{id:entity.id,expectedRevision:garment.revision,clientMutationId:mutationId(),patch:{measurements:measured}},403,readOnlyBearer);
    await getFail("updateGarment",{id:entity.id,expectedRevision:garment.revision,clientMutationId:mutationId(),patch:{measurements:measured}},404,otherBearer);
    const oldPatch=await success("updateGarment",{id:entity.id,expectedRevision:garment.revision,clientMutationId:mutationId(),patch:{notes:"旧客户端未传尺寸字段"}});
    expect(oldPatch.item.measurements).toEqual(official);
    // Old workspace clients may replace an entire payload, but omitted
    // measurements must survive; never conflate omission with explicit null.
    const raw=(await query.detail({resource:"garments",id:entity.id,userId})).data;
    const {measurements: _old,...legacyPayload}=raw.payload;
    await command.update({resource:"garments",entityId:entity.id,userId,deviceId,command:{expectedRevision:raw.revision,clientMutationId:randomUUID(),payload:{...legacyPayload,material:"棉"},assetMutations:[]}});
    garment=await success("getGarment",{id:entity.id});
    expect(garment.measurements).toEqual(official);
    const patch={id:entity.id,expectedRevision:garment.revision,clientMutationId:mutationId(),patch:{measurements:measured}};
    const updated=await success("updateGarment",patch);
    expect(updated.item.measurements).toEqual(measured);
    expect(await success("updateGarment",patch)).toEqual(updated);
    await getFail("updateGarment",{...patch,clientMutationId:mutationId(),patch:{measurements:null}},409);
    const cleared=await success("updateGarment",{id:entity.id,expectedRevision:updated.item.revision,clientMutationId:mutationId(),patch:{measurements:null}});
    expect(cleared.item).not.toHaveProperty("measurements");
    expect((await query.detail({resource:"garments",id:entity.id,userId})).data.payload).not.toHaveProperty("measurements");
    await success("deleteGarment",{id:entity.id,expectedRevision:cleared.item.revision,clientMutationId:mutationId()});
  });

  it("appends original bytes, retains/promotes the existing primary, denies stale/foreign scopes and replays across transports",async()=>{
    const primarySource={kind:"owner_photo",note:"合成原始实拍"};
    const created=await call("createGarment",{clientMutationId:randomUUID(),payload:{...basic,name:"独立合成追加图片",legacyItemId:90101},image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:primarySource}},bearer,"/api/agent/actions");
    expect(created.statusCode).toBe(200);
    const g=created.json().data.entity;
    const first=await success("getGarment",{id:g.id});
    expect(first.images[0].provenance).toEqual(primarySource);
    const prior=first.images[0].assetId;
    const payloadImage=await sharp(randomBytes(360*320*4),{raw:{width:360,height:320,channels:4}}).png().toBuffer();
    expect(payloadImage.length).toBeGreaterThan(128*1024);
    const secondarySource={kind:"ai_reconstruction",note:"仅合成原物参考还原"};
    const img={mimeType:"image/png",base64:payloadImage.toString("base64"),provenance:secondarySource};
    const countFiles=()=>readdirSync(tmp,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).length;
    const initialFiles=countFiles();
    const a={garmentId:g.id,expectedRevision:first.revision,clientMutationId:mutationId(),makePrimary:false,image:img};
    const appended=await success("appendGarmentImage",a);
    expect(appended.item.images).toHaveLength(2);
    expect(appended.item.images.find((i:any)=>i.isPrimary).assetId).toBe(prior);
    const newAsset=appended.item.images.find((i:any)=>i.assetId!==prior).assetId;
    expect(appended.item.images.find((i:any)=>i.assetId===newAsset).provenance).toEqual(secondarySource);
    const bytes=await assetGet(g.id,newAsset,"original");
    expect(bytes.rawPayload).toEqual(payloadImage);
    const thumb=await assetGet(g.id,newAsset,"thumbnail");
    expect(thumb.headers["content-type"]).toContain("image/webp");
    expect((await sharp(thumb.rawPayload).metadata()).hasAlpha).toBe(true);
    // The fresh stage used during replay is safely abandoned, not duplicated.
    const replay=usingMcp?await app.inject({method:"POST",url:"/api/agent/ui/actions",headers:{authorization:bearer},payload:{action:"appendGarmentImage",args:a}}):await native("appendGarmentImage",a);
    expect(usingMcp?replay.json().data:replay.json().result.structuredContent.data).toEqual(appended);
    expect(countFiles()-initialFiles).toBe(2);
    await getFail("appendGarmentImage",{...a,makePrimary:true},409);
    await getFail("appendGarmentImage",{...a,image:{...img,provenance:{kind:"owner_photo",note:"不同来源"}}},409);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId(),image:{...img,provenance:{kind:"official_product",sourceUrl:"https://brand.example.invalid/?token=FAKE"}}},400);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId()},409);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId()},404,otherBearer);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId()},403,readOnlyBearer);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId()},403,writeNoImageBearer);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId(),image:{...img,mimeType:"image/jpeg"}},usingMcp?400:422);
    await getFail("appendGarmentImage",{...a,clientMutationId:mutationId(),image:{mimeType:"image/png",base64:"not valid!!!"}},usingMcp?400:422);
    expect(countFiles()-initialFiles).toBe(2);
    const replacement=await sharp({create:{width:37,height:94,channels:4,background:{r:15,g:70,b:80,alpha:.5}}}).png().toBuffer();
    const newSource={kind:"official_product",sourceUrl:"https://brand.example.invalid/exact",note:"合成同款来源"};
    const promote={garmentId:g.id,expectedRevision:appended.item.revision,clientMutationId:mutationId(),makePrimary:true,image:{mimeType:"image/png",base64:replacement.toString("base64"),provenance:newSource}};
    // Concurrent identical requests across owner advisory/receipt both complete,
    // one new original+thumbnail only.
    const [one,two]=await Promise.all([success("appendGarmentImage",promote),success("appendGarmentImage",promote)]);
    expect(one).toEqual(two);
    const ready=await success("getGarment",{id:g.id});
    expect(ready.images).toHaveLength(3);
    const promotedId=ready.images.find((i:any)=>i.isPrimary).assetId;
    expect(promotedId).not.toBe(prior);
    expect(ready.images[0].assetId).toBe(promotedId);
    expect(ready.images.some((i:any)=>i.assetId===prior)).toBe(true);
    expect(ready.images.some((i:any)=>i.assetId===newAsset)).toBe(true);
    expect(ready.images.find((i:any)=>i.assetId===prior).provenance).toEqual(primarySource);
    expect(ready.images.find((i:any)=>i.assetId===newAsset).provenance).toEqual(secondarySource);
    expect(ready.images.find((i:any)=>i.assetId===promotedId).provenance).toEqual(newSource);
    expect((await assetGet(g.id,promotedId,"original")).rawPayload).toEqual(replacement);
    expect((await assetGet(g.id,prior,"original")).rawPayload).toEqual(photo);
    expect(countFiles()-initialFiles).toBe(4);
    const restored=await success("setPrimaryImage",{garmentId:g.id,expectedRevision:ready.revision,clientMutationId:mutationId(),assetId:prior});
    expect(restored.item.images[0]).toMatchObject({assetId:prior,provenance:primarySource,isPrimary:true});
    expect(restored.item.images.find((i:any)=>i.assetId===promotedId).provenance).toEqual(newSource);
    const unbound=await pool.query("select count(*)::int AS n from assets where user_id=any($1::uuid[]) and temporary_session_id IS NOT NULL and deleted_at IS NULL",[owners]);
    expect(unbound.rows[0].n).toBe(0);
    // Existing missing-image garment defaults to the newly added primary.
    const blank=await seed("garments",{...basic,name:"合成无图单品"});
    const initial=await success("appendGarmentImage",{garmentId:blank.id,expectedRevision:blank.revision,clientMutationId:mutationId(),image:promote.image});
    expect(initial.item.images).toHaveLength(1);
    expect(initial.item.images[0].isPrimary).toBe(true);
  },30_000);

  it("creates AI and real outfits with real owned UUID membership, cover and date adopt/wear/cancel",async()=>{
    const a=await seed("garments",{...basic,name:"无旧数字编号合成A"});
    const b=await seed("garments",{...basic,name:"无旧数字编号合成B"});
    const cover=await sharp({create:{width:62,height:83,channels:4,background:{r:15,g:70,b:80,alpha:.5}}}).png().toBuffer();
    const args={name:"新合成 AI 套装",scene:"通勤",source:"ai_generated",itemIds:[a.id,b.id],clientMutationId:mutationId(),coverImage:{mimeType:"image/png",base64:cover.toString("base64"),provenance:{kind:"ai_generated_outfit",note:"合成效果图"}}};
    const saved=await success("createOutfit",args);
    expect(saved.item).toMatchObject({name:args.name,scene:args.scene,source:"ai_generated",itemIds:args.itemIds,revision:1});
    expect(saved.item.coverImage.isPrimary).toBe(true);
    expect(saved.item.coverImage.provenance.kind).toBe("ai_generated_outfit");
    const outfitId=saved.item.id, asset=saved.item.coverImage.assetId;
    expect((await assetGet(outfitId,asset,"original",bearer,"outfits")).rawPayload).toEqual(cover);
    expect((await assetGet(outfitId,asset,"thumbnail",bearer,"outfits")).headers["content-type"]).toContain("image/webp");
    expect((await assetGet(outfitId,asset,"original",otherBearer,"outfits")).statusCode).toBe(404);
    expect((await success("listOutfits",{source:"ai_generated"})).items.some((o:any)=>o.id===outfitId)).toBe(true);
    expect((await success("listOutfits",{source:"real_photo"})).items.some((o:any)=>o.id===outfitId)).toBe(false);
    expect(await success("getOutfit",{id:outfitId})).toEqual(saved.item);
    expect(await success("createOutfit",args)).toEqual(saved);
    await getFail("createOutfit",{...args,name:"不允许相同ID异请求"},409);
    await getFail("createOutfit",{...args,itemIds:[a.id,foreignGarment.id],clientMutationId:mutationId()},404);
    await getFail("createOutfit",{...args,itemIds:[a.id,a.id],clientMutationId:mutationId()},400);
    await getFail("createOutfit",{...args,clientMutationId:mutationId()},403,writeNoImageBearer);
    await getFail("createOutfit",{...args,clientMutationId:mutationId()},403,readOnlyBearer);
    const textOnlyOutfit=await success("createOutfit",{name:"纯文字授权套装",source:"real_photo",itemIds:[a.id],clientMutationId:mutationId()},writeNoImageBearer);
    expect(textOnlyOutfit.item.coverImage).toBeNull();
    const textOnlyWish=await success("createWishlistItem",{name:"纯文字授权种草",category:"tops",colors:{mode:"single",primary:"绿"},clientMutationId:mutationId()},writeNoImageBearer);
    expect(textOnlyWish.item.images).toHaveLength(0);
    const noCover=await success("createOutfit",{name:"合成实拍无封面",source:"real_photo",itemIds:[a.id],clientMutationId:mutationId()});
    expect(noCover.item.coverImage).toBeNull();
    expect(noCover.item.source).toBe("real_photo");
    const d="2099-07-21";
    const adopted=await success("adoptRecommendation",{date:d,title:saved.item.name,itemIds:args.itemIds,outfitId,clientMutationId:mutationId()});
    expect(adopted.plan).toMatchObject({outfitId,itemIds:args.itemIds,status:"planned"});
    const marked=await success("markWorn",{date:d,planId:adopted.plan.id,expectedRevision:adopted.plan.revision,clientMutationId:mutationId()});
    expect((await success("getToday",{date:d})).worn.outfitId).toBe(outfitId);
    expect((await success("getGarment",{id:a.id})).wornDates).toContain(d);
    const current=(await success("getToday",{date:d})).worn;
    await success("cancelWorn",{date:d,planId:current.id,expectedRevision:current.revision,clientMutationId:mutationId()});
    expect((await success("getGarment",{id:a.id})).wornDates).not.toContain(d);
    expect((await success("getToday",{date:d})).primary.outfitId).toBe(outfitId);
    expect(marked).toHaveProperty("syncVersion");
    const unbound=await pool.query("select count(*)::int AS n from assets where user_id=any($1::uuid[]) and temporary_session_id IS NOT NULL and deleted_at IS NULL",[owners]);
    expect(unbound.rows[0].n).toBe(0);
  },30_000);

  it("rolls back an interrupted two-variant upload, cleans the first file, and retries safely",async()=>{
    const garment=await seed("garments",{...basic,name:"合成故障回滚单品"});
    const countFiles=()=>readdirSync(tmp,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).length;
    const before=countFiles(),version=(await success("getSyncVersion")).syncVersion;
    const args={garmentId:garment.id,expectedRevision:garment.revision,clientMutationId:mutationId(),makePrimary:true,image:{mimeType:"image/png",base64:photo.toString("base64")}};
    const original=assets.uploadTemporary.bind(assets);
    const failUpload=vi.spyOn(assets,"uploadTemporary").mockImplementation(async input=>{
      if(input.mimeType==="image/webp")throw new Error("synthetic thumbnail storage failure");
      return original(input);
    });
    try{await getFail("appendGarmentImage",args,500);} finally{failUpload.mockRestore();}
    expect(countFiles()).toBe(before);
    expect((await success("getGarment",{id:garment.id})).images).toHaveLength(0);
    expect((await success("getSyncVersion")).syncVersion).toBe(version);
    const retried=await success("appendGarmentImage",args);
    expect(retried.item.images).toHaveLength(1);
    expect(countFiles()).toBe(before+2);
    expect((await assetGet(garment.id,retried.item.images[0].assetId,"original")).rawPayload).toEqual(photo);
  },30_000);

  it("creates and evaluates a wishlist with a genuine image and converts once without any storage location",async()=>{
    const options={name:"独立合成种草",category:"tops",colors:{mode:"single",primary:"绿"},
      seasons:["autumn"],styles:["casual"],temperatureRange:{minC:12,maxC:20},notes:"AI估计：薄内搭通勤",price:199,
      productUrl:"https://brand.example.invalid/product/new?sku=123",productColorName:"合成官方色",productColorCode:"SYNTH-A",
      assessment:{verdict:"consider",score:70,summary:"合成匹配评估",similarOwnedItemIds:[foreignGarment.id],
        suggestedOutfits:[{title:"合成组合",itemIds:[foreignGarment.id],reason:"合成示例"}],matchReasons:["测试"]},
      image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"verified_retail",sourceUrl:"https://shop.example.invalid/synthetic"}},clientMutationId:mutationId()};
    const locations=await success("listLocations",{},otherBearer);
    expect(locations.items).toHaveLength(0);
    const result=await success("createWishlistItem",options,otherBearer);
    expect(result.item).toMatchObject({name:options.name,status:"interested",productColorName:"合成官方色",productColorCode:"SYNTH-A",assessment:{verdict:"consider",similarOwnedItemIds:[foreignGarment.id]}});
    const item=result.item;
    expect(item.images).toHaveLength(1);
    expect((await assetGet(item.id,item.images[0].assetId,"original",otherBearer,"wishlist")).rawPayload).toEqual(photo);
    expect(await success("createWishlistItem",options,otherBearer)).toEqual(result);
    await getFail("createWishlistItem",{...options,assessment:{...options.assessment,similarOwnedItemIds:[garmentA.id]},clientMutationId:mutationId()},404,otherBearer);
    await getFail("createWishlistItem",{...options,productUrl:"https://example.invalid/?token=secret",clientMutationId:mutationId()},400,otherBearer);
    const reevaluated=await success("updateWishlistItem",{id:item.id,expectedRevision:item.revision,clientMutationId:mutationId(),patch:{productColorName:"复核后的官方色",productColorCode:"SYNTH-B",assessment:{verdict:"worth_buying",summary:"合成复核",similarOwnedItemIds:[foreignGarment.id]}}},otherBearer);
    expect(reevaluated.item).toMatchObject({productColorName:"复核后的官方色",productColorCode:"SYNTH-B",assessment:{verdict:"worth_buying"}});
    const purchase={id:item.id,expectedRevision:reevaluated.item.revision,clientMutationId:mutationId(),status:"purchased"};
    const converted=await success("setWishlistStatus",purchase,otherBearer);
    expect(converted.item.status).toBe("purchased");
    expect(converted.createdGarment).toMatchObject({name:item.name,locationId:"home",status:"active",productColorName:"复核后的官方色",productColorCode:"SYNTH-B"});
    expect(converted.createdGarment.images[0].assetId).toBe(item.images[0].assetId);
    expect(converted.createdGarment.images[0].provenance).toEqual(item.images[0].provenance);
    expect((await assetGet(converted.createdGarment.id,item.images[0].assetId,"original",otherBearer)).rawPayload).toEqual(photo);
    expect(await success("setWishlistStatus",purchase,otherBearer)).toEqual(converted);
    const purchasedAgain=await success("setWishlistStatus",{...purchase,expectedRevision:converted.item.revision,clientMutationId:mutationId()},otherBearer);
    expect(purchasedAgain.createdGarment).toBeUndefined();
  },30_000);

  it("creates and incrementally edits a trip packing list preserving existing checks and rejecting incorrect owner, revision or implicit removal",async()=>{
    const a=await seed("garments",{...basic,name:"合成打包衣物"});
    const input={title:"合成旅行清单",startDate:"2099-08-01",endDate:"2099-08-04",locationSummary:"合成城市",
      items:[{garmentId:a.id,dateKeys:["2099-08-02"]},{label:"手动充电线",category:"电子物品",checked:true}],clientMutationId:mutationId()};
    const result=await success("upsertPackingList",input);
    expect(result.list).toMatchObject({title:input.title,dates:"2099-08-01 – 2099-08-04",locationSummary:input.locationSummary,revision:1});
    expect(result.list.items).toHaveLength(2);
    const linked=result.list.items.find((i:any)=>i.garmentId===a.id);
    const manual=result.list.items.find((i:any)=>i.label==="手动充电线");
    expect(linked.day).toBe("2099-08-02");
    expect(manual.checked).toBe(true);
    expect(await success("upsertPackingList",input)).toEqual(result);
    const edit={tripSlug:result.list.tripSlug,expectedRevision:result.list.revision,clientMutationId:mutationId(),
      items:[{id:manual.id,label:"充电线改名"},{label:"合成雨伞"}]};
    const next=await success("upsertPackingList",edit);
    expect(next.list.items).toHaveLength(3);
    expect(next.list.items.find((i:any)=>i.id===manual.id)).toMatchObject({label:"充电线改名",checked:true});
    expect(next.list.items.find((i:any)=>i.id===linked.id).garmentId).toBe(a.id);
    expect((await success("getPackingList",{tripSlug:result.list.tripSlug})).revision).toBe(next.list.revision);
    await getFail("upsertPackingList",{...edit,clientMutationId:mutationId()},409);
    await getFail("upsertPackingList",{...edit,expectedRevision:next.list.revision,clientMutationId:mutationId()},404,otherBearer);
    await getFail("upsertPackingList",{...edit,expectedRevision:next.list.revision,items:[{garmentId:foreignGarment.id,label:"foreign"}],clientMutationId:mutationId()},404);
    await getFail("upsertPackingList",{...edit,expectedRevision:next.list.revision,items:[{label:"日期错误",dateKeys:["2099-09-01"]}],clientMutationId:mutationId()},usingMcp?400:422);
    const after=await success("upsertPackingList",{tripSlug:result.list.tripSlug,expectedRevision:next.list.revision,items:[],removeItemIds:[manual.id],clientMutationId:mutationId()});
    expect(after.list.items).toHaveLength(2);
    expect(after.list.items.some((i:any)=>i.id===manual.id)).toBe(false);
    expect((await success("listPackingLists")).items.some((i:any)=>i.tripSlug===after.list.tripSlug)).toBe(true);
    const toggled=await success("togglePackingItem",{tripSlug:after.list.tripSlug,itemId:linked.id,checked:true,expectedRevision:after.list.revision,clientMutationId:mutationId()});
    expect(toggled.list.items.find((i:any)=>i.id===linked.id).checked).toBe(true);
  },30_000);

  it("atomically saves exactly one primary and two backups, requires version snapshot, and rolls back an interrupted full replacement",async()=>{
    const garments=await Promise.all([1,2,3,4].map(i=>seed("garments",{...basic,name:"合成计划衣物"+i})));
    const d="2099-09-04";
    const choices=garments.slice(0,3).map((g,i)=>({title:"合成计划"+i,itemIds:[g.id]}));
    const request={date:d,primary:choices[0],backups:choices.slice(1),expectedPlans:[],clientMutationId:mutationId()};
    const first=await success("setDailyRecommendations",request);
    expect(first.primary.title).toBe(choices[0]!.title);
    expect(first.backups).toHaveLength(2);
    expect(new Set(first.backups.map((p:any)=>p.title))).toEqual(new Set(choices.slice(1).map(c=>c.title)));
    expect(await success("setDailyRecommendations",request)).toEqual(first);
    await getFail("setDailyRecommendations",{...request,clientMutationId:mutationId()},409);
    const expectedPlans=[first.primary,...first.backups].map((p:any)=>({planId:p.id,expectedRevision:p.revision}));
    const replacing={...request,primary:{title:"合成新主计划",itemIds:[garments[3]!.id]},backups:[choices[0],{title:"合成故障",itemIds:[garments[1]!.id]}],expectedPlans,replaceExisting:true,clientMutationId:mutationId()};
    await getFail("setDailyRecommendations",{...replacing,replaceExisting:false,clientMutationId:mutationId()},409);
    await getFail("setDailyRecommendations",{...replacing,backups:[choices[0],{title:"foreign",itemIds:[foreignGarment.id]}],clientMutationId:mutationId()},404);
    // Inject failure after prior plans were deleted and new plans partly written.
    const original=WorkspaceCommandService.prototype.create;
    const fault=vi.spyOn(WorkspaceCommandService.prototype,"create").mockImplementation(function(this:WorkspaceCommandService,input){
      if(input.resource==="outfit-plans"&&input.command.payload.title==="合成故障")throw new Error("intentional synthetic failure");
      return original.call(this,input);
    });
    const version=(await success("getSyncVersion")).syncVersion;
    try{await getFail("setDailyRecommendations",replacing,500);}finally{fault.mockRestore();}
    const preserved=await success("getToday",{date:d});
    expect(preserved.primary.id).toBe(first.primary.id);
    expect(new Set(preserved.backups.map((p:any)=>p.id))).toEqual(new Set(first.backups.map((p:any)=>p.id)));
    expect((await success("getSyncVersion")).syncVersion).toBe(version);
    const replaced=await success("setDailyRecommendations",replacing);
    expect(replaced.primary.title).toBe("合成新主计划");
    expect(replaced.backups).toHaveLength(2);
    const done=await success("markWorn",{date:d,planId:replaced.primary.id,expectedRevision:replaced.primary.revision,clientMutationId:mutationId()});
    expect(done).toHaveProperty("syncVersion");
    await getFail("setDailyRecommendations",{...request,clientMutationId:mutationId()},409);
    expect((await success("getToday",{date:d})).worn.id).toBe(replaced.primary.id);
  },30_000);

  it("reclassifies real legacy color/category values with new shade, official color metadata and grouped filters without resetting entity history",async()=>{
    const old=await seed("garments",{...basic,name:"合成旧分类鞋",category:"shoes",subcategory:"sneakers",
      colors:{mode:"single",primary:"蓝"},price:321,locationId:"old-location",wornDates:["2099-01-15"]});
    const before=await success("getGarment",{id:old.id});
    expect(before.colors.primary).toBe("蓝");
    const patch={subcategory:"hiking_shoes",colors:{mode:"main_with_accent",primary:"钢铁蓝",accents:["橙"]},
      productColorName:"合成官方款色名",productColorCode:"SYNTH-STBL"};
    const updated=await success("updateGarment",{id:old.id,expectedRevision:before.revision,clientMutationId:mutationId(),patch});
    expect(updated.item).toMatchObject({id:old.id,revision:before.revision+1,subcategory:"hiking_shoes",colors:patch.colors,
      productColorName:patch.productColorName,productColorCode:patch.productColorCode,locationId:"old-location",price:321,wornDates:["2099-01-15"]});
    for(const filter of [{category:"shoes",subcategory:"hiking_shoes",colorFamily:"blue"},{colorFamily:"orange"},{color:"钢铁蓝"},{query:"SYNTH-STBL"}]){
      const response=await success("listGarments",{filter,limit:1000});
      expect(response.items.some((g:any)=>g.id===old.id)).toBe(true);
    }
    expect((await success("listGarments",{filter:{colorFamily:"green"},limit:1000})).items.some((g:any)=>g.id===old.id)).toBe(false);
  });

  it("records only wardrobe-relevant uncertainties, confirms partially and completely with revision-safe authority and preserves images/history",async()=>{
    const clear={name:"高置信度合成衣物",category:"tops",subcategory:"shirt",colors:{mode:"single",primary:"黑"},seasons:[],styles:[],status:"active",needsReview:false};
    const confident=await native("create_garment",{clientMutationId:randomUUID(),payload:clear});
    const cid=confident.json().result?.structuredContent?.entity?.id;
    expect(cid).toBeTruthy();
    expect(await success("getGarment",{id:cid})).toMatchObject({needsReview:false});
    const issues=[{field:"colors",reason:"阴影使冷灰与钢铁蓝不易区分",aiJudgment:"暂定灰",candidates:["灰","钢铁蓝"],status:"pending"},
      {field:"material",reason:"标签不清，材质未知",status:"pending"},
      {field:"seasons",reason:"缺少内衬信息",aiJudgment:"暂定秋季",status:"pending"}];
    const created=await native("create_garment",{clientMutationId:randomUUID(),payload:{...clear,name:"合成待核对",colors:{mode:"single",primary:"灰"},needsReview:true,reviewIssues:issues,material:"合成暂定材质",seasons:["autumn"],price:199,wornDates:["2099-01-10"]},image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"owner_photo"}}});
    const id=created.json().result?.structuredContent?.entity?.id;
    expect(id).toBeTruthy();
    const original=await success("getGarment",{id});
    expect(original).toMatchObject({needsReview:true,reviewIssues:issues,price:199,wornDates:["2099-01-10"]});
    const unchanged=await success("updateGarment",{id,expectedRevision:original.revision,clientMutationId:mutationId(),patch:{notes:"普通编辑不等于确认"}});
    expect(unchanged.item).toMatchObject({needsReview:true,reviewIssues:issues});
    const invalidCode=usingMcp?400:422;
    const base={id,expectedRevision:unchanged.item.revision,clientMutationId:mutationId()};
    await getFail("updateGarment",{...base,patch:{needsReview:false}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:[]}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues.map((x,i)=>i===0?{...x,reason:"伪造原因",status:"confirmed"}:x)}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues.map((x,i)=>i===0?{...x,status:"skipped"}:x)}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues.map((x,i)=>i===0?{...x,status:"corrected"}:x)}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues,needsReview:false}},invalidCode);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues}},404,otherBearer);
    await getFail("updateGarment",{...base,clientMutationId:mutationId(),patch:{reviewIssues:issues}},403,readOnlyBearer);
    const partialIssues=issues.map((x,i)=>i===0?{...x,status:"corrected"}:i===1?{...x,status:"skipped"}:x);
    const part={id,expectedRevision:unchanged.item.revision,clientMutationId:mutationId(),patch:{colors:{mode:"single",primary:"钢铁蓝"},reviewIssues:partialIssues,needsReview:true}};
    const partial=await success("updateGarment",part);
    expect(partial.item).toMatchObject({needsReview:true,reviewIssues:partialIssues,colors:part.patch.colors,price:199,wornDates:["2099-01-10"]});
    expect(partial.item).not.toHaveProperty("material");
    expect((await success("listGarments",{filter:{needsReview:true},limit:1000})).items.some((g:any)=>g.id===id)).toBe(true);
    const repeat=usingMcp?await app.inject({method:"POST",url:"/api/agent/ui/actions",headers:{authorization:bearer},payload:{action:"updateGarment",args:part}}):await native("updateGarment",part);
    expect(usingMcp?repeat.json().data:repeat.json().result.structuredContent.data).toEqual(partial);
    const stale=await getFail("updateGarment",{...part,clientMutationId:mutationId()},409);
    expect(stale.current).toMatchObject({id,revision:partial.item.revision,needsReview:true});
    const completeIssues=partialIssues.map((x,i)=>i===2?{...x,status:"confirmed"}:x);
    const complete={id,expectedRevision:partial.item.revision,clientMutationId:mutationId(),patch:{reviewIssues:completeIssues,needsReview:false}};
    const finished=await success("updateGarment",complete);
    expect(finished.item).toMatchObject({id,needsReview:false,reviewIssues:completeIssues,seasons:["autumn"],price:199,wornDates:["2099-01-10"]});
    expect(finished.item.images[0]).toMatchObject({assetId:original.images[0].assetId,provenance:{kind:"owner_photo"}});
    expect((await assetGet(id,original.images[0].assetId,"original")).rawPayload).toEqual(photo);
    expect(await success("updateGarment",complete)).toEqual(finished);
    const list=(await success("listGarments",{limit:1000})).items;
    expect(list.find((g:any)=>g.id===id)).toMatchObject({needsReview:false,reviewIssues:completeIssues});
    expect((await success("getGarment",{id})).revision).toBe(finished.item.revision);
    expect((await success("listGarments",{filter:{needsReview:true},limit:1000})).items.some((g:any)=>g.id===id)).toBe(false);
    expect((await success("listGarments",{filter:{needsReview:false},limit:1000})).items.some((g:any)=>g.id===id)).toBe(true);
  },30_000);

  it("legacy unknown reason remains explicit, ordinary updates do not clear, actual review permits confirmation without changing attributes",async()=>{
    const seeded=await seed("garments",{...basic,name:"合成旧标记",needsReview:true});
    const old=await success("getGarment",{id:seeded.id});
    const legacy={field:"legacy",reason:"旧版待核对标记，原始原因未记录",status:"pending"};
    expect(old).toMatchObject({needsReview:true,reviewIssues:[legacy]});
    const ordinary=await success("updateGarment",{id:old.id,expectedRevision:old.revision,clientMutationId:mutationId(),patch:{name:"合成旧标记改名"}});
    expect(ordinary.item).toMatchObject({needsReview:true,reviewIssues:[legacy]});
    const final=await success("updateGarment",{id:old.id,expectedRevision:ordinary.item.revision,clientMutationId:mutationId(),patch:{needsReview:false,reviewIssues:[{...legacy,status:"confirmed"}]}});
    expect(final.item).toMatchObject({needsReview:false,reviewIssues:[{...legacy,status:"confirmed"}]});
    const needed=await seed("garments",{...basic,name:"合成未知颜色",colors:{mode:"single",primary:"未标注"}});
    const unknown=await success("getGarment",{id:needed.id});
    const colorIssue=unknown.reviewIssues.find((x:any)=>x.field==="colors");
    expect(colorIssue).toBeTruthy();
    await getFail("updateGarment",{id:needed.id,expectedRevision:unknown.revision,clientMutationId:mutationId(),patch:{reviewIssues:[{...colorIssue,status:"confirmed"}],needsReview:false}},usingMcp?400:422);
    const resolved=await success("updateGarment",{id:needed.id,expectedRevision:unknown.revision,clientMutationId:mutationId(),patch:{colors:{mode:"single",primary:"蓝"},reviewIssues:[{...colorIssue,status:"corrected"}],needsReview:false}});
    expect(resolved.item).toMatchObject({needsReview:false,colors:{mode:"single",primary:"蓝"}});
  },30_000);


  it("persists ranked candidate evidence and optional owner comments while keeping pending state; canonical choice and legacy input are compatible",async()=>{
    const originalIssue={field:"subcategory",reason:"合成资料仅说明防风，无法确定细分类",aiJudgment:"暂定夹克",candidates:["jacket","softshell"],status:"pending"};
    const item=await seed("garments",{...basic,category:"tops",subcategory:"jacket",name:"合成候选夹克",needsReview:true,reviewIssues:[{field:"legacy",reason:"旧版待核对标记，原始原因未记录",status:"confirmed"},originalIssue]});
    const original=await success("getGarment",{id:item.id});
    expect(original.reviewIssues[1]).toEqual(originalIssue);
    expect(original.reviewIssues[1]).not.toHaveProperty("aiConfidence");
    expect(original.reviewIssues[1]).not.toHaveProperty("candidateDetails");
    // These numbers are synthetic test fixtures, not estimates for a real garment.
    const details=[{value:"jacket",reason:"合成依据A",confidence:.62},{value:"softshell",reason:"合成依据B",confidence:.38}];
    const enriched=[original.reviewIssues[0],{...originalIssue,prompt:"我暂时分不清这件是夹克还是软壳，你能帮我确认一下吗？",candidateDetails:details,aiConfidence:.62}];
    const metadataEdit={id:item.id,expectedRevision:original.revision,clientMutationId:mutationId(),patch:{reviewIssues:enriched,needsReview:true}};
    const first=await success("updateGarment",metadataEdit);
    expect(first.item).toMatchObject({id:item.id,subcategory:"jacket",needsReview:true,reviewIssues:enriched});
    const invalidCode=usingMcp?400:422;
    await getFail("updateGarment",{...metadataEdit,clientMutationId:mutationId(),expectedRevision:first.item.revision,patch:{reviewIssues:[enriched[0],{...enriched[1],candidateDetails:details.map(x=>({...x,confidence:.5}))}],needsReview:true}},invalidCode);
    await getFail("updateGarment",{...metadataEdit,clientMutationId:mutationId(),expectedRevision:first.item.revision,patch:{reviewIssues:[enriched[0],{...enriched[1],aiConfidence:1.2}],needsReview:true}},400);
    const note="合成用户说明：有弹性面料，待人工进一步核对";
    const noted=[enriched[0],{...enriched[1],ownerNote:note}];
    const savedNote=await success("updateGarment",{id:item.id,expectedRevision:first.item.revision,clientMutationId:mutationId(),patch:{reviewIssues:noted,needsReview:true}});
    expect(savedNote.item).toMatchObject({subcategory:"jacket",needsReview:true,reviewIssues:noted});
    // "Other" comments remain pending and do not make guesses into facts.
    await getFail("updateGarment",{id:item.id,expectedRevision:savedNote.item.revision,clientMutationId:mutationId(),patch:{reviewIssues:noted,needsReview:false}},invalidCode);
    const selected={id:item.id,expectedRevision:savedNote.item.revision,clientMutationId:mutationId(),patch:{subcategory:"softshell",reviewIssues:[enriched[0],{...originalIssue,status:"corrected"}],needsReview:false}};
    const chosen=await success("updateGarment",selected);
    // Old client omits new optional fields; the authoritative record preserves them.
    expect(chosen.item).toMatchObject({id:item.id,subcategory:"softshell",needsReview:false,reviewIssues:[noted[0],{...noted[1],status:"corrected"}]});
    expect(await success("updateGarment",selected)).toEqual(chosen);
    await getFail("updateGarment",{...selected,clientMutationId:mutationId()},409);
    expect((await success("listGarments",{filter:{needsReview:true},limit:1000})).items.some((g:any)=>g.id===item.id)).toBe(false);
    const noNumericIssue={field:"subcategory",reason:"合成未知置信度",candidateDetails:[{value:"jacket",reason:"合成描述"}],status:"pending"};
    const noNum=await seed("garments",{...basic,name:"合成无数值候选",category:"tops",subcategory:"jacket",needsReview:true,reviewIssues:[noNumericIssue]});
    const read=await success("getGarment",{id:noNum.id});
    expect(read.reviewIssues[0]).toEqual(noNumericIssue);
    expect(read.reviewIssues[0].candidateDetails[0]).not.toHaveProperty("confidence");
  },30_000);

  it("enforces P0-01 legacy image sanitization, bypass rejection, dynamic images:read gating, P0-02 replay compatibility, and P0-03 precondition_failed",async()=>{
    // 1. Legacy list_garments / get_garment strip assetRefs & protected image keys without images:read
    const readWithImg=await app.inject({method:"POST",url:"/wardrobe/mcp",headers:{authorization:bearer},payload:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"get_garment",arguments:{id:garmentA.id}}}});
    expect(readWithImg.json().result.structuredContent.data.assetRefs?.imageDataUrl).toBeTruthy();
    const readNoImg=await app.inject({method:"POST",url:"/wardrobe/mcp",headers:{authorization:writeNoImageBearer},payload:{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"get_garment",arguments:{id:garmentA.id}}}});
    const noImgEntity=readNoImg.json().result.structuredContent.data;
    expect(noImgEntity.assetRefs).toEqual({});
    expect(noImgEntity.payload).not.toHaveProperty("imageDataUrl");
    expect(noImgEntity.payload).not.toHaveProperty("primaryImageAssetId");
    expect(noImgEntity.payload).not.toHaveProperty("imageProvenanceByAssetId");
    expect(noImgEntity.payload).not.toHaveProperty("referenceOutfitImages");
    expect(readNoImg.json().result.content).toHaveLength(1);

    // 2. Legacy create_garment blocks hidden image bypass keys & data URIs & requires images:read when image supplied
    for(const badPayload of [
      {...basic,imageDataUrl:"https://evil.example/x.png"},
      {...basic,primaryImageAssetId:originalAssetId},
      {...basic,imageProvenanceByAssetId:{[originalAssetId]:{kind:"owner_photo"}}},
      {...basic,referenceOutfitImages:[{id:"r1"}]},
      {...basic,notes:"data:image/png;base64,aaaa"},
    ]){
      const blocked=await call("createGarment",{clientMutationId:randomUUID(),payload:badPayload},bearer,"/api/agent/actions");
      expect(blocked.statusCode).toBe(422);
    }
    const imgNoPerm=await call("createGarment",{clientMutationId:randomUUID(),payload:{...basic,name:"无权限传图"},image:{mimeType:"image/png",base64:photo.toString("base64")}},writeNoImageBearer,"/api/agent/actions");
    expect(imgNoPerm.statusCode).toBe(403);

    // 3. Legacy create_garment replays idempotently, detects different payload as 409 mutation_conflict, and commits at most once concurrently
    const legacyId=randomUUID();
    const legacyArgs={clientMutationId:legacyId,payload:{...basic,name:"旧回执并发衣物"},image:{mimeType:"image/png",base64:photo.toString("base64")}};
    const race=await Promise.all([
      call("createGarment",legacyArgs,bearer,"/api/agent/actions"),
      call("createGarment",legacyArgs,bearer,"/api/agent/actions"),
    ]);
    expect(race.map(r=>r.statusCode)).toEqual([200,200]);
    expect(race[0]!.json().data.entity.id).toBe(race[1]!.json().data.entity.id);
    const conflictLegacy=await call("createGarment",{...legacyArgs,payload:{...basic,name:"不同内容"}},bearer,"/api/agent/actions");
    expect(conflictLegacy.statusCode).toBe(409);
    expect(conflictLegacy.json().code).toBe("mutation_conflict");
    // Replaying image-bearing legacy receipt without images:read is denied
    const replayTextOnly=await call("createGarment",{clientMutationId:randomUUID(),payload:{...basic,name:"纯文字旧建衣"}},writeNoImageBearer,"/api/agent/actions");
    expect(replayTextOnly.statusCode).toBe(200);
    expect(replayTextOnly.json().data.entity.assetRefs ?? {}).toEqual({});

    // 4. Failed upload cleans up temporary session leaving zero unbound temporary assets
    const origUpload=assets.uploadTemporary.bind(assets);
    const failOnce=vi.spyOn(assets,"uploadTemporary").mockImplementationOnce(async()=>{throw new Error("boom");});
    try{
      const failed=await call("createGarment",{clientMutationId:randomUUID(),payload:{...basic,name:"失败清理"},image:{mimeType:"image/png",base64:photo.toString("base64")}},bearer,"/api/agent/actions");
      expect(failed.statusCode).toBe(500);
    } finally {failOnce.mockRestore();}
    const unbound=await pool.query("select count(*)::int as n from assets where user_id=$1 and temporary_session_id is not null and deleted_at is null",[userId]);
    expect(unbound.rows[0].n).toBe(0);
    void origUpload;

    // 5. Removing a worn plan returns 409 precondition_failed (not revision_conflict)
    const d="2099-08-19";
    const adopted=await success("adoptRecommendation",{date:d,title:"前提条件测试",itemIds:[garmentA.id],clientMutationId:mutationId()});
    const worn=await success("markWorn",{date:d,planId:adopted.plan.id,expectedRevision:adopted.plan.revision,clientMutationId:mutationId()});
    const delWornErr=await getFail("removePlan",{planId:worn.plan.id,expectedRevision:worn.plan.revision,clientMutationId:mutationId()},409);
    expect(delWornErr.code).toBe("precondition_failed");
    expect(delWornErr.message).toContain("请先取消实际穿着");
  },30_000);

  it("supports Stage 4 G1/G2 packing tombstone & weatherLocation, G4 fields, G5 updateOutfit snapshot preservation, G6 scoped provenance, and G8 swapBackup guard",async()=>{
    // G1 + G2: upsertPackingList with weatherLocation, omit preserves, deletePackingList tombstones without deleting trip-plans, re-enable works, null clears
    const hz={locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai",centroidLatitude:30.25,centroidLongitude:120.16};
    const createdTrip=await success("upsertPackingList",{
      title:"阶段四杭州行程",
      startDate:"2099-09-01",
      endDate:"2099-09-03",
      locationSummary:"西湖",
      weatherLocation:hz,
      items:[{label:"雨伞",checked:true}],
      clientMutationId:mutationId(),
    });
    const tripSlug=createdTrip.list.tripSlug;
    expect(createdTrip.list.weatherLocation).toEqual({locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai"});
    expect(createdTrip.list.weatherLocation).not.toHaveProperty("centroidLatitude");

    const preserved=await success("upsertPackingList",{
      tripSlug,
      expectedRevision:createdTrip.list.revision,
      items:[{label:"防晒霜"}],
      clientMutationId:mutationId(),
    });
    expect(preserved.list.weatherLocation).toEqual({locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai"});

    const tombstoned=await success("deletePackingList",{
      tripSlug,
      expectedRevision:preserved.list.revision,
      clientMutationId:mutationId(),
    });
    expect(tombstoned.deletedTripSlug).toBe(tripSlug);
    await getFail("getPackingList",{tripSlug},404);
    expect((await success("listPackingLists")).items.some((x:any)=>x.tripSlug===tripSlug)).toBe(false);
    expect((await success("getToday",{date:"2099-09-01"})).nextTrip).toBeNull();
    // Underlying trip-plans row and weatherLocation remain intact in PostgreSQL
    const rawTrip=(await pool.query("select deleted_at,payload from trip_plans where id=$1 and user_id=$2",[tripSlug,userId])).rows[0];
    expect(rawTrip.deleted_at).toBeNull();
    expect(rawTrip.payload.packingEnabled).toBe(false);
    expect(rawTrip.payload.weatherLocation).toMatchObject({locationId:"101210101",displayName:"杭州"});

    const reEnabled=await success("upsertPackingList",{
      tripSlug,
      expectedRevision:tombstoned.revision,
      weatherLocation:null,
      items:[{label:"外套"}],
      clientMutationId:mutationId(),
    });
    expect(reEnabled.list.weatherLocation).toBeNull();
    expect(reEnabled.list.items.map((x:any)=>x.label)).toEqual(["外套"]);

    // G4: updateGarment / updateWishlistItem productUrl + garment formality/warmth/fitNotes/aiStyleAdvice
    const gNow=await success("getGarment",{id:garmentA.id});
    const gEdited=await success("updateGarment",{
      id:garmentA.id,
      expectedRevision:gNow.revision,
      clientMutationId:mutationId(),
      patch:{
        productUrl:"https://brand.example.com/item/123",
        formality:3,
        warmth:4,
        fitNotes:"略微宽松",
        aiStyleAdvice:{summary:"适合秋冬通勤",scenes:["通勤"],pairingTips:["配直筒裤"],avoidTips:[]},
      },
    });
    expect(gEdited.item).toMatchObject({
      productUrl:"https://brand.example.com/item/123",
      formality:3,
      warmth:4,
      fitNotes:"略微宽松",
      aiStyleAdvice:{summary:"适合秋冬通勤",scenes:["通勤"],pairingTips:["配直筒裤"],avoidTips:[]},
    });
    expect(gEdited.item.aiStyleAdvice.generatedAt).toBeTruthy();
    const gCleared=await success("updateGarment",{
      id:garmentA.id,
      expectedRevision:gEdited.item.revision,
      clientMutationId:mutationId(),
      patch:{productUrl:null,fitNotes:null,aiStyleAdvice:null},
    });
    expect(gCleared.item.productUrl).toBeUndefined();
    expect(gCleared.item.fitNotes).toBeUndefined();
    expect(gCleared.item.aiStyleAdvice).toBeUndefined();
    await getFail("updateGarment",{
      id:garmentA.id,
      expectedRevision:gCleared.item.revision,
      clientMutationId:mutationId(),
      patch:{productUrl:"https://brand.example.com/item?token=secret"},
    },400);

    const wCreated=await success("createWishlistItem",{
      name:"阶段四纯文字种草",
      category:"tops",
      colors:{mode:"single",primary:"黑"},
      clientMutationId:mutationId(),
    },writeNoImageBearer);
    const wEdited=await success("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wCreated.item.revision,
      clientMutationId:mutationId(),
      patch:{productUrl:"https://shop.example.com/p/9"},
    },writeNoImageBearer);
    expect(wEdited.item.productUrl).toBe("https://shop.example.com/p/9");
    expect(wEdited.item.images).toHaveLength(0);

    // Adding/removing wishlist image without images:read is rejected (403); text-only edit above succeeded.
    const noImgWishAddRes=await call("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wEdited.item.revision,
      clientMutationId:mutationId(),
      patch:{image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"verified_retail",sourceUrl:"https://shop.example.com/p/9",note:"无图权限拒绝"}}},
    },writeNoImageBearer);
    expect(noImgWishAddRes.statusCode).toBe(403);
    const noImgWishClearRes=await call("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wEdited.item.revision,
      clientMutationId:mutationId(),
      patch:{image:null},
    },writeNoImageBearer);
    expect(noImgWishClearRes.statusCode).toBe(403);

    // Reject ai_generated_outfit provenance on wishlist image update
    const badWishProvRes=await call("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wEdited.item.revision,
      clientMutationId:mutationId(),
      patch:{image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"ai_generated_outfit",note:"不应允许"}}},
    });
    expect(badWishProvRes.statusCode).toBe(422);

    // Attach image in-place to an existing imageless wishlist item (same id, no delete+recreate)
    const wishImgMid=mutationId();
    const wWithImg=await success("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wEdited.item.revision,
      clientMutationId:wishImgMid,
      patch:{price:1979,image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"official_product",sourceUrl:"https://brand.example.com/8en9",note:"种草补图"}}},
    });
    expect(wWithImg.item.id).toBe(wCreated.item.id);
    expect(wWithImg.item.price).toBe(1979);
    expect(wWithImg.item.images).toHaveLength(1);
    const firstWishAssetId=wWithImg.item.images[0].assetId;
    expect(wWithImg.item.images[0].provenance).toMatchObject({kind:"official_product",note:"种草补图"});
    // Verify image bytes are immediately downloadable via authenticated asset route
    const wishThumbRes=await app.inject({method:"GET",url:`/api/agent/ui/assets/wishlist/${wCreated.item.id}/${firstWishAssetId}/thumbnail`,headers:{authorization:bearer}});
    expect(wishThumbRes.statusCode).toBe(200);
    const wishOrigRes=await app.inject({method:"GET",url:`/api/agent/ui/assets/wishlist/${wCreated.item.id}/${firstWishAssetId}/original`,headers:{authorization:bearer}});
    expect(wishOrigRes.statusCode).toBe(200);
    expect(wishOrigRes.rawPayload.equals(photo)).toBe(true);
    // Idempotent replay with same clientMutationId returns identical item & assetId
    const wWithImgReplay=await success("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wEdited.item.revision,
      clientMutationId:wishImgMid,
      patch:{price:1979,image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"official_product",sourceUrl:"https://brand.example.com/8en9",note:"种草补图"}}},
    });
    expect(wWithImgReplay.item.images[0].assetId).toBe(firstWishAssetId);

    // Replace existing wishlist image with a new image and verify provenance updates without leaking old assetId
    const wReplacedImg=await success("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wWithImg.item.revision,
      clientMutationId:mutationId(),
      patch:{image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"owner_photo",note:"种草换图"}}},
    });
    expect(wReplacedImg.item.images).toHaveLength(1);
    expect(wReplacedImg.item.images[0].assetId).not.toBe(firstWishAssetId);
    expect(wReplacedImg.item.images[0].provenance).toMatchObject({kind:"owner_photo",note:"种草换图"});

    // Clear wishlist image with null
    const wClearedImg=await success("updateWishlistItem",{
      id:wCreated.item.id,
      expectedRevision:wReplacedImg.item.revision,
      clientMutationId:mutationId(),
      patch:{image:null},
    });
    expect(wClearedImg.item.images).toHaveLength(0);

    // G5: updateOutfit itemIds/favorite/coverImage + P0-04 worn historical snapshot preservation
    const g1=await seed("garments",{...basic,name:"快照第一件"});
    const g2=await seed("garments",{...basic,name:"快照第二件"});
    const g3=await seed("garments",{...basic,name:"第三件替换测试"});
    const oCreated=await success("createOutfit",{
      name:"快照保护测试套装",
      source:"ai_generated",
      itemIds:[g1.id,g2.id],
      coverImage:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"ai_generated_outfit",note:"初始封面"}},
      clientMutationId:mutationId(),
    });
    expect(oCreated.item.images).toHaveLength(1);
    const oldCoverAssetId=oCreated.item.coverImage.assetId;
    const dSnap="2099-09-10";
    const adoptedO=await success("adoptRecommendation",{date:dSnap,title:"穿前快照测试",itemIds:[g1.id,g2.id],outfitId:oCreated.item.id,clientMutationId:mutationId()});
    const wornO=await success("markWorn",{date:dSnap,planId:adoptedO.plan.id,expectedRevision:adoptedO.plan.revision,clientMutationId:mutationId()});

    // Text-only updateOutfit works without images:read; changing coverImage without images:read is rejected (403)
    const oAfterWear=await success("getOutfit",{id:oCreated.item.id},writeNoImageBearer);
    const oTextEdit=await success("updateOutfit",{
      id:oCreated.item.id,
      expectedRevision:oAfterWear.revision,
      clientMutationId:mutationId(),
      patch:{favorite:true,itemIds:[g1.id,g3.id]},
    },writeNoImageBearer);
    expect(oTextEdit.item.favorite).toBe(true);
    expect(oTextEdit.item.itemIds.sort()).toEqual([g1.id,g3.id].sort());
    const noImgCoverRes=await call("updateOutfit",{
      id:oCreated.item.id,
      expectedRevision:oTextEdit.item.revision,
      clientMutationId:mutationId(),
      patch:{coverImage:null},
    },writeNoImageBearer);
    expect(noImgCoverRes.statusCode).toBe(403);

    // Replace cover preserving old cover in images[]
    const oCoverEdit=await success("updateOutfit",{
      id:oCreated.item.id,
      expectedRevision:oTextEdit.item.revision,
      clientMutationId:mutationId(),
      patch:{coverImage:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"ai_generated_outfit",note:"新封面"}}},
    });
    expect(oCoverEdit.item.images.length).toBeGreaterThanOrEqual(2);
    expect(oCoverEdit.item.images.some((img:any)=>img.assetId===oldCoverAssetId)).toBe(true);

    // P0-04: historical worn plan still reports [g1, g2], and cancelWorn removes dSnap from g1 & g2 only (not g3)
    const snapToday=await success("getToday",{date:dSnap});
    expect(snapToday.worn.itemIds.sort()).toEqual([g1.id,g2.id].sort());
    await success("cancelWorn",{date:dSnap,planId:wornO.plan.id,expectedRevision:wornO.plan.revision,clientMutationId:mutationId()});
    expect((await success("getGarment",{id:g2.id})).wornDates).not.toContain(dSnap);
    expect((await success("getGarment",{id:g3.id})).wornDates).not.toContain(dSnap);

    // G6: updateImageProvenance scoped per (resource, entityId, assetId)
    const wishImg=await success("createWishlistItem",{
      name:"共享资产来源测试",
      category:"tops",
      colors:{mode:"single",primary:"白"},
      image:{mimeType:"image/png",base64:photo.toString("base64"),provenance:{kind:"owner_photo",note:"种草初始"}},
      clientMutationId:mutationId(),
    });
    const converted=await success("setWishlistStatus",{id:wishImg.item.id,status:"purchased",expectedRevision:wishImg.item.revision,clientMutationId:mutationId()});
    const sharedAssetId=wishImg.item.images[0].assetId;
    const gUpdatedProv=await success("updateImageProvenance",{
      resource:"garments",
      entityId:converted.createdGarment.id,
      assetId:sharedAssetId,
      expectedRevision:converted.createdGarment.revision,
      clientMutationId:mutationId(),
      provenance:{kind:"official_product",sourceUrl:"https://brand.example.com/p/1",note:"衣橱已确认"},
    });
    expect(gUpdatedProv.item.images.find((i:any)=>i.assetId===sharedAssetId).provenance).toMatchObject({kind:"official_product",note:"衣橱已确认"});
    expect((await success("getWishlistItem",{id:wishImg.item.id})).images.find((i:any)=>i.assetId===sharedAssetId).provenance).toMatchObject({kind:"owner_photo",note:"种草初始"});
    await getFail("updateImageProvenance",{
      resource:"garments",
      entityId:converted.createdGarment.id,
      assetId:sharedAssetId,
      expectedRevision:gUpdatedProv.item.revision,
      clientMutationId:mutationId(),
      provenance:{kind:"ai_generated_outfit",note:"禁止标单品"},
    },usingMcp?400:422);
    const provNoPerm=await call("updateImageProvenance",{
      resource:"garments",
      entityId:converted.createdGarment.id,
      assetId:sharedAssetId,
      expectedRevision:gUpdatedProv.item.revision,
      clientMutationId:mutationId(),
      provenance:null,
    },writeNoImageBearer);
    expect(provNoPerm.statusCode).toBe(403);

    // G8: swapBackup rejects promoting an already-primary plan
    const dSwap="2099-09-12";
    const p1=await success("adoptRecommendation",{date:dSwap,title:"已是主推",itemIds:[garmentA.id],clientMutationId:mutationId()});
    const swapErr=await getFail("swapBackup",{date:dSwap,backupPlanId:p1.plan.id,expectedRevision:p1.plan.revision,clientMutationId:mutationId()},409);
    expect(swapErr.code).toBe("precondition_failed");
  },30_000);

});
