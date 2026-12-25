import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import Fastify from "fastify";
import sharp from "sharp";
import * as dbSchema from "../src/db/schema.js";
import { PersonalAgentGrantService } from "../src/agent/grants.js";
import { registerPersonalAgentRoutes } from "../src/agent/routes.js";
import { WorkspaceCommandService } from "../src/workspace/command-service.js";
import { WorkspaceQueryService } from "../src/workspace/query-service.js";
import { LocalFileStorageProvider } from "../src/storage/local-file-storage.js";
import { AssetService } from "../src/assets/service.js";
import { RecommendationWorkspaceAdapter } from "../src/recommendations/workspace-adapter.js";

const url = new URL(process.env.WARDROBE_AGENT_TEST_DATABASE_URL ?? "");
if (
  !["postgresql:", "postgres:"].includes(url.protocol) ||
  !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
  !["/wardrobe_agent_test", "/wardrobe_test"].includes(url.pathname) ||
  url.search !== ""
) {
  throw new Error("An isolated local agent test database is required");
}

const pool = new Pool({ connectionString: url.toString(), max: 10 });
const db = drizzle(pool, { schema: dbSchema });
const grants = new PersonalAgentGrantService(db);
const command = new WorkspaceCommandService(db);
const query = new WorkspaceQueryService(db);
const app = Fastify();
const tmp = mkdtempSync(join(tmpdir(), "wardrobe-v24-"));
const assets = new AssetService(new LocalFileStorageProvider(tmp, 15 * 1024 * 1024), db);
const adapter = new RecommendationWorkspaceAdapter(pool);

const userA = randomUUID();
const userB = randomUUID();
let bearerA = "";
let bearerB = "";
const mid = () => `v24-${randomUUID()}`;
const usingMcp = process.env.WARDROBE_UI_TEST_TRANSPORT === "mcp";

async function call(action: string, args: Record<string, unknown> = {}, token = bearerA) {
  if (usingMcp) {
    const res = await app.inject({
      method: "POST",
      url: "/wardrobe/mcp",
      headers: { authorization: token },
      payload: { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name: action, arguments: args } },
    });
    expect(res.statusCode).toBe(200);
    const result = res.json().result;
    const body = result.structuredContent;
    expect(result.isError).toBe("error" in body);
    const code = body.error?.code;
    const status =
      ({ not_connected: 403, not_found: 404, revision_conflict: 409, mutation_conflict: 409, precondition_failed: 409, validation: 400, server: 500 } as Record<string, number>)[code] ??
      200;
    return { statusCode: status, json: () => body, body: JSON.stringify(body) };
  }
  return app.inject({
    method: "POST",
    url: "/api/agent/ui/actions",
    headers: { authorization: token },
    payload: { action, args, actionCallId: randomUUID() },
  });
}

async function ok(action: string, args: Record<string, unknown> = {}, token = bearerA) {
  const res = await call(action, args, token);
  expect(res.statusCode, `${action}: ${res.body}`).toBe(200);
  return res.json().data;
}

async function fail(action: string, args: Record<string, unknown>, expectedStatuses: number[], token = bearerA) {
  const res = await call(action, args, token);
  expect(expectedStatuses, `${action}: got ${res.statusCode} ${res.body}`).toContain(res.statusCode);
  return res.json().error;
}

async function createGarmentViaLegacy(name: string, subcategory: string, token = bearerA, extraPayload: Record<string, unknown> = {}, image?: { mimeType: string; base64: string }) {
  const res = await app.inject({
    method: "POST",
    url: "/wardrobe/mcp",
    headers: { authorization: token },
    payload: {
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: {
        name: "create_garment",
        arguments: {
          clientMutationId: randomUUID(),
          payload: {
            name,
            category: "tops",
            subcategory,
            colors: { mode: "single", primary: "黑" },
            seasons: ["autumn", "winter"],
            styles: ["outdoor"],
            ...extraPayload,
          },
          ...(image ? { image } : {}),
        },
      },
    },
  });
  expect(res.statusCode, res.body).toBe(200);
  const entity = res.json().result.structuredContent.entity;
  expect(entity.id).toBeTruthy();
  return entity;
}

beforeAll(async () => {
  await pool.query("insert into users (id) values ($1), ($2)", [userA, userB]);
  const gA = await grants.create({ userId: userA, client: "muse", label: "v24 A", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] });
  const gB = await grants.create({ userId: userB, client: "muse", label: "v24 B", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] });
  bearerA = `Bearer ${gA.accessToken}`;
  bearerB = `Bearer ${gB.accessToken}`;
  registerPersonalAgentRoutes(app, grants, null, query, command, assets, { manageBySession: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.query("delete from users where id = any($1::uuid[])", [[userA, userB]]);
  await pool.end();
  rmSync(tmp, { recursive: true, force: true });
});

describe("Wardora v2.4.0 contracts, profiles, observations, layout snapshots & foregroundBox", () => {
  it("isolates wardrobe_preferences from tryOn profiles and enforces strict optimistic locking", async () => {
    // Seed a tryOn profile for userA
    await command.create({
      resource: "profiles",
      userId: userA,
      deviceId: "seed-dev",
      command: { clientMutationId: randomUUID(), payload: { profileType: "tryOn", timezone: "Asia/Tokyo" }, assetMutations: [] },
    });

    const empty = await ok("getWardrobeProfile", {});
    expect(empty).toMatchObject({ exists: false, revision: 0, profile: {} });

    // Create with expectedRevision=0
    const created = await ok("updateWardrobeProfile", {
      expectedRevision: 0,
      clientMutationId: mid(),
      patch: { workdayDefaultScene: "通勤会议", thermalBias: "cold_sensitive", preferredScenes: ["commute", "hiking_outdoor"] },
    });
    expect(created).toMatchObject({
      exists: true,
      revision: 1,
      profile: { workdayDefaultScene: "通勤会议", thermalBias: "cold_sensitive", preferredScenes: ["commute", "hiking_outdoor"] },
    });

    // Attempting expectedRevision=0 again must 409 with latest current
    const createConflict = await fail("updateWardrobeProfile", {
      expectedRevision: 0,
      clientMutationId: mid(),
      patch: { thermalBias: "heat_sensitive" },
    }, [409]);
    expect(createConflict.code).toBe("revision_conflict");
    expect(createConflict.current.revision).toBe(1);

    // Stale revision must 409
    const stale = await fail("updateWardrobeProfile", {
      expectedRevision: 99,
      clientMutationId: mid(),
      patch: { thermalBias: "normal" },
    }, [409]);
    expect(stale.code).toBe("revision_conflict");
    expect(stale.current.revision).toBe(1);

    // Clearing a single field via null preserves others
    const updated = await ok("updateWardrobeProfile", {
      expectedRevision: 1,
      clientMutationId: mid(),
      patch: { restDayDefaultScene: "城市漫步", workdayDefaultScene: null },
    });
    expect(updated.revision).toBe(2);
    expect(updated.profile.workdayDefaultScene).toBeUndefined();
    expect(updated.profile.restDayDefaultScene).toBe("城市漫步");
    expect(updated.profile.thermalBias).toBe("cold_sensitive");

    // Dual-owner isolation: userB still sees empty profile
    expect(await ok("getWardrobeProfile", {}, bearerB)).toMatchObject({ exists: false, revision: 0, profile: {} });

    // RecommendationWorkspaceAdapter MUST still read tryOn profile, never wardrobe_preferences
    const users = await adapter.listEnabledUsers();
    expect(users.find((u) => u.userId === userA)?.timezone).toBe("Asia/Tokyo");
    const loaded = await adapter.load(userA, "2026-12-26", "2026-12-26", "Asia/Tokyo");
    expect(loaded.input.dateContextInput.timezone).toBe("Asia/Tokyo");
    expect(loaded.input.dateContextInput.userProfile.thermalBias).toBe("normal");
  });

  it("supports wearProfile (with 10-axis styleAffinity), preserves omitted fields on legacy updates, and manages observations cleanly", async () => {
    const wp = {
      layerSuitability: { shell: "preferred", mid: "avoid" },
      sceneSuitability: { hiking_outdoor: "preferred", formal: "avoid" },
      functionalFeatures: { windproof: "confirmed", waterproof: "confirmed" },
      styleAffinity: { outdoor_tech: 3, minimal: 2, sweet_romantic: 0 },
      source: "ai_inferred",
    };
    const g = await createGarmentViaLegacy("合成硬壳", "hardshell", bearerA, { wearProfile: wp });
    const detail1 = await ok("getGarment", { id: g.id });
    expect(detail1.wearProfile).toMatchObject(wp);

    // Reject invalid data: URI in observation
    await fail("recordGarmentObservation", {
      garmentId: g.id,
      expectedRevision: detail1.revision,
      clientMutationId: mid(),
      observation: { source: "owner", note: "看图 data:image/png;base64,AAA" },
    }, [400, 422]);

    // Record observation with idempotency
    const obsMut = mid();
    const recRes = await ok("recordGarmentObservation", {
      garmentId: g.id,
      expectedRevision: detail1.revision,
      clientMutationId: obsMut,
      observation: {
        source: "owner",
        topic: "comfort",
        sentiment: "negative",
        context: { date: "2026-12-25", scene: "徒步", layerRole: "shell" },
        note: "右脚踝磨脚，需要换厚袜子",
      },
    });
    const replayRes = await ok("recordGarmentObservation", {
      garmentId: g.id,
      expectedRevision: detail1.revision,
      clientMutationId: obsMut,
      observation: {
        source: "owner",
        topic: "comfort",
        sentiment: "negative",
        context: { date: "2026-12-25", scene: "徒步", layerRole: "shell" },
        note: "右脚踝磨脚，需要换厚袜子",
      },
    });
    expect(replayRes.observation.id).toBe(recRes.observation.id);

    // Legacy full-object update omitting wearProfile & observations MUST preserve both
    const curEntity = await query.detail({ resource: "garments", id: g.id, userId: userA });
    const { wearProfile: _w, observations: _o, ...legacyPayload } = curEntity.data.payload;
    await command.update({
      resource: "garments",
      entityId: g.id,
      userId: userA,
      deviceId: "legacy-app",
      command: { expectedRevision: curEntity.data.revision, clientMutationId: randomUUID(), payload: { ...legacyPayload, notes: "旧端修改备注" }, assetMutations: [] },
    });

    const afterLegacy = await ok("getGarment", { id: g.id });
    expect(afterLegacy.wearProfile).toMatchObject(wp);
    expect(afterLegacy.observations).toHaveLength(1);
    expect(afterLegacy.observationCount).toBe(1);

    // listGarments returns observationHighlights & query matches observation note
    const listed = await ok("listGarments", { filter: { query: "磨脚" } });
    expect(listed.items.some((x: any) => x.id === g.id)).toBe(true);
    const listedItem = listed.items.find((x: any) => x.id === g.id);
    expect(listedItem.observationHighlights).toHaveLength(1);
    expect(listedItem.observations).toBeUndefined();

    // Resolving removes it from unresolved highlights but keeps it in full observations
    const resolved = await ok("updateGarmentObservation", {
      garmentId: g.id,
      observationId: recRes.observation.id,
      expectedRevision: afterLegacy.revision,
      clientMutationId: mid(),
      resolved: true,
      resolvedNote: "换美利奴厚袜后解决",
    });
    expect(resolved.observation.resolvedAt).toBeTruthy();
    const afterResolveList = await ok("listGarments", { filter: { query: "磨脚" } });
    expect(afterResolveList.items.find((x: any) => x.id === g.id).observationHighlights).toBeUndefined();

    // Enforce 80-observation limit via direct payload seed
    const seed80 = Array.from({ length: 80 }, (_, i) => ({
      id: randomUUID(),
      recordedAt: "2026-12-25T00:00:00.000Z",
      source: "owner",
      note: `观察记录 #${i}`,
    }));
    const fullG = await createGarmentViaLegacy("满额单品", "t_shirt");
    const fgRow = await query.detail({ resource: "garments", id: fullG.id, userId: userA });
    await command.update({
      resource: "garments",
      entityId: fullG.id,
      userId: userA,
      deviceId: "seed",
      command: { expectedRevision: fgRow.data.revision, clientMutationId: randomUUID(), payload: { ...fgRow.data.payload, observations: seed80 }, assetMutations: [] },
    });
    await fail("recordGarmentObservation", {
      garmentId: fullG.id,
      expectedRevision: fgRow.data.revision + 1,
      clientMutationId: mid(),
      observation: { source: "owner", note: "第 81 条" },
    }, [400, 422]);

    // Explicit null clears wearProfile
    const cleared = await ok("updateGarment", {
      id: g.id,
      expectedRevision: resolved.item.revision,
      clientMutationId: mid(),
      patch: { wearProfile: null },
    });
    expect(cleared.item.wearProfile).toBeUndefined();
  });

  it("validates layoutMembers, freezes actualLayoutMembers on worn history, cascades deletes, and computes foregroundBox on new transparent images", async () => {
    const shell = await createGarmentViaLegacy("合成外壳", "hardshell");
    const midLayer = await createGarmentViaLegacy("合成中层", "fleece_jacket");
    const base = await createGarmentViaLegacy("合成打底", "t_shirt");
    const foreign = await createGarmentViaLegacy("他人衣物", "t_shirt", bearerB);

    // Reject layoutMembers not in itemIds or duplicate or cross-owner
    await fail("createOutfit", {
      name: "非法套装",
      source: "ai_generated",
      itemIds: [shell.id, midLayer.id],
      layoutMembers: [{ garmentId: base.id, layerRole: "base", layerOrder: 2 }],
      clientMutationId: mid(),
    }, [400, 422]);
    await fail("createOutfit", {
      name: "跨账号套装",
      source: "ai_generated",
      itemIds: [shell.id, foreign.id],
      clientMutationId: mid(),
    }, [404]);

    // Create outfit with explicit sparse layoutMembers
    const lmInitial = [
      { garmentId: shell.id, layerRole: "shell", layerOrder: 0 },
      { garmentId: midLayer.id, layerRole: "mid", layerOrder: 1 },
    ];
    const outfitRes = await ok("createOutfit", {
      name: "三层测试套装",
      scene: "户外",
      source: "ai_generated",
      itemIds: [shell.id, midLayer.id, base.id],
      layoutMembers: lmInitial,
      clientMutationId: mid(),
    });
    expect(outfitRes.item.layoutMembers).toEqual(lmInitial);

    // Plan inherits layoutMembers and persists notes
    const planDate = "2099-08-10";
    const adopted = await ok("adoptRecommendation", {
      date: planDate,
      title: "三层计划",
      scene: "山野",
      notes: "外防风内保暖",
      itemIds: [shell.id, midLayer.id, base.id],
      outfitId: outfitRes.item.id,
      clientMutationId: mid(),
    });
    expect(adopted.plan.layoutMembers).toEqual(lmInitial);
    expect(adopted.plan.notes).toBe("外防风内保暖");

    // Mark worn -> freezes actualLayoutMembers
    const worn = await ok("markWorn", {
      date: planDate,
      planId: adopted.plan.id,
      expectedRevision: adopted.plan.revision,
      clientMutationId: mid(),
    });
    expect(worn.plan.status).toBe("worn");
    expect(worn.plan.actualLayoutMembers).toBeUndefined(); // projected via layoutMembers
    expect(worn.plan.layoutMembers).toEqual(lmInitial);

    // Updating outfit layoutMembers & itemIds MUST keep worn plan historical layoutMembers frozen
    const outfitBeforeUpdate = await ok("getOutfit", { id: outfitRes.item.id });
    const lmFlipped = [
      { garmentId: midLayer.id, layerRole: "outer", layerOrder: 0 },
      { garmentId: shell.id, layerRole: "mid", layerOrder: 1 },
    ];
    await ok("updateOutfit", {
      id: outfitRes.item.id,
      expectedRevision: outfitBeforeUpdate.revision,
      clientMutationId: mid(),
      patch: { layoutMembers: lmFlipped },
    });
    const todayAfter = await ok("getToday", { date: planDate });
    expect(todayAfter.worn.layoutMembers).toEqual(lmInitial);

    // Cancel worn clears actualLayoutMembers cleanly
    const cancelled = await ok("cancelWorn", {
      date: planDate,
      planId: worn.plan.id,
      expectedRevision: worn.plan.revision,
      clientMutationId: mid(),
    });
    expect(cancelled.plan.status).toBe("planned");

    // Delete midLayer -> cascades out of outfit.layoutMembers
    const midDetail = await ok("getGarment", { id: midLayer.id });
    await ok("deleteGarment", { id: midLayer.id, expectedRevision: midDetail.revision, clientMutationId: mid() });
    const outfitAfterDel = await ok("getOutfit", { id: outfitRes.item.id });
    expect(outfitAfterDel.layoutMembers).toEqual([{ garmentId: shell.id, layerRole: "mid", layerOrder: 1 }]);

    // New transparent PNG upload produces normalized foregroundBox and propagates to ImageRef
    const transparentPng = await sharp({
      create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([
        {
          input: await sharp({ create: { width: 100, height: 120, channels: 4, background: { r: 30, g: 90, b: 160, alpha: 255 } } }).png().toBuffer(),
          left: 50,
          top: 40,
        },
      ])
      .png()
      .toBuffer();

    const gWithImg = await createGarmentViaLegacy("带透明留白新图", "t_shirt", bearerA, {}, {
      mimeType: "image/png",
      base64: transparentPng.toString("base64"),
    });
    const gWithImgDto = await ok("getGarment", { id: gWithImg.id });
    const fg = gWithImgDto.images[0]?.foregroundBox;
    expect(fg).toBeDefined();
    expect(fg.x).toBeGreaterThan(0.2);
    expect(fg.x).toBeLessThan(0.3);
    expect(fg.y).toBeGreaterThan(0.15);
    expect(fg.y).toBeLessThan(0.25);
    expect(fg.w).toBeGreaterThan(0.45);
    expect(fg.w).toBeLessThan(0.55);
    expect(fg.h).toBeGreaterThan(0.55);
    expect(fg.h).toBeLessThan(0.65);
    expect(fg.fillRatio).toBeGreaterThan(0.25);
    expect(fg.fillRatio).toBeLessThan(0.35);

    // setDailyRecommendations writes primary + 2 backups with layoutMembers & notes
    const recDate = "2099-08-15";
    const pants = await createGarmentViaLegacy("合成长裤", "jeans", bearerA, { category: "pants" });
    const shoe = await createGarmentViaLegacy("合成徒步鞋", "hiking_boots", bearerA, { category: "shoes" });
    const lmPrimary = [
      { garmentId: shell.id, layerRole: "shell", layerOrder: 0 },
      { garmentId: base.id, layerRole: "base", layerOrder: 1 },
    ];
    const lmBackup1 = [
      { garmentId: shell.id, layerRole: "outer", layerOrder: 0 },
      { garmentId: pants.id, bodyZone: "lower" },
    ];
    const dailySaved = await ok("setDailyRecommendations", {
      date: recDate,
      primary: {
        title: "主推叠穿",
        scene: "户外徒步",
        notes: "外层硬壳防风，内层排汗打底",
        itemIds: [shell.id, base.id, pants.id],
        layoutMembers: lmPrimary,
      },
      backups: [
        {
          title: "备选一",
          scene: "通勤",
          notes: "轻便防风组合",
          itemIds: [shell.id, pants.id],
          layoutMembers: lmBackup1,
        },
        {
          title: "备选二",
          scene: "休闲",
          notes: "基础款出行",
          itemIds: [base.id, pants.id, shoe.id],
        },
      ],
      expectedPlans: [],
      replaceExisting: false,
      clientMutationId: mid(),
    });
    expect(dailySaved.primary.layoutMembers).toEqual(lmPrimary);
    expect(dailySaved.primary.notes).toBe("外层硬壳防风，内层排汗打底");
    expect(dailySaved.backups).toHaveLength(2);

    const todayRec = await ok("getToday", { date: recDate });
    expect(todayRec.primary.layoutMembers).toEqual(lmPrimary);
    expect(todayRec.primary.notes).toBe("外层硬壳防风，内层排汗打底");
    const b1 = todayRec.backups.find((b: any) => b.title === "备选一");
    expect(b1.layoutMembers).toEqual(lmBackup1);
    expect(b1.notes).toBe("轻便防风组合");
  });
});
