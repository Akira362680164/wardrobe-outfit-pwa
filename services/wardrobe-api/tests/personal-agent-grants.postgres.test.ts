import { randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as dbSchema from "../src/db/schema.js";
import { PersonalAgentGrantService } from "../src/agent/grants.js";
import Fastify from "fastify";
import sharp from "sharp";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalFileStorageProvider } from "../src/storage/local-file-storage.js";
import { AssetService } from "../src/assets/service.js";
import { WorkspaceCommandService } from "../src/workspace/command-service.js";
import { WorkspaceQueryService } from "../src/workspace/query-service.js";
import { registerPersonalAgentRoutes } from "../src/agent/routes.js";

const url = requireIsolatedDatabaseUrl(process.env.WARDROBE_AGENT_TEST_DATABASE_URL);
const schema = `run_personal_agent_grants_${process.pid}`;
const admin = new Pool({ connectionString: url, max: 2 });
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const migrationsDir = resolve(process.cwd(), "migrations");

function requireIsolatedDatabaseUrl(value: string | undefined): string {
  if (!value) throw new Error("Set WARDROBE_AGENT_TEST_DATABASE_URL to a local wardrobe_test or wardrobe_agent_test database before running this PostgreSQL test.");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("WARDROBE_AGENT_TEST_DATABASE_URL must be a local PostgreSQL URL for an isolated test database."); }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  const localHosts = new Set(["", "localhost", "127.0.0.1", "[::1]"]);
  const allowedProtocols = new Set(["postgres:", "postgresql:"]);
  const allowedDatabases = new Set(["wardrobe_test", "wardrobe_agent_test"]);
  if (!allowedProtocols.has(parsed.protocol) || !allowedDatabases.has(databaseName) || !localHosts.has(parsed.hostname) || parsed.searchParams.has("host")) {
    throw new Error("WARDROBE_AGENT_TEST_DATABASE_URL must use a local socket or loopback and database wardrobe_test or wardrobe_agent_test.");
  }
  return value;
}
let pool: Pool;
let publicPool: Pool;
let service: PersonalAgentGrantService;

beforeAll(async () => {
  await admin.query(`drop schema if exists ${quote(schema)} cascade`);
  await admin.query(`create schema ${quote(schema)}`);
  const client = await admin.connect();
  try {
    await client.query(`set search_path to ${quote(schema)}`);
    for (const file of readdirSync(migrationsDir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort()) {
      await client.query(readFileSync(resolve(migrationsDir, file), "utf8"));
    }
  } finally { client.release(); }
  pool = new Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 3 });
  publicPool = new Pool({ connectionString: url, max: 3 });
  service = new PersonalAgentGrantService(drizzle(pool, { schema: dbSchema }));
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await publicPool?.end();
  await admin.query(`drop schema if exists ${quote(schema)} cascade`);
  await admin.end();
}, 30_000);

describe("personal agent grant persistence", () => {
  it("hashes tokens, isolates users, and revokes one grant without affecting other grants", async () => {
    const userA = randomUUID();
    const userB = randomUUID();
    const disabledUser = randomUUID();
    const client = await pool.connect();
    try { await client.query("insert into users (id) values ($1), ($2), ($3)", [userA, userB, disabledUser]); }
    finally { client.release(); }
    const createdA1 = await service.create({ userId: userA, client: "muse", label: "Muse A", scopes: ["wardrobe:read"] });
    const createdA2 = await service.create({ userId: userA, client: "muse", label: "Muse A second", scopes: ["wardrobe:read", "wardrobe:write"] });
    const createdB = await service.create({ userId: userB, client: "muse", label: "Muse B", scopes: ["wardrobe:read"] });
    const disabledGrant = await service.create({ userId: disabledUser, client: "muse", label: "Disabled user", scopes: ["wardrobe:read"] });
    expect(createdA1.accessToken).toMatch(/^wdr_muse_/);
    const raw = await pool.query("select token_hash from personal_agent_grants where id = $1", [createdA1.grant.id]);
    expect(raw.rows[0].token_hash).not.toBe(createdA1.accessToken);
    expect(await service.authenticate(`Bearer ${createdA1.accessToken}`)).toMatchObject({ userId: userA, scopes: ["wardrobe:read"] });
    expect(await service.authenticate(`Bearer ${createdB.accessToken}`)).toMatchObject({ userId: userB });
    await pool.query("update users set disabled_at = now() where id = $1", [disabledUser]);
    expect(await service.authenticate(`Bearer ${disabledGrant.accessToken}`)).toBeNull();
    expect((await service.list(userA)).map((x) => x.id)).toEqual([createdA2.grant.id, createdA1.grant.id]);
    expect(await service.revoke(userA, createdA1.grant.id)).toBe(true);
    expect(await service.authenticate(`Bearer ${createdA1.accessToken}`)).toBeNull();
    expect(await service.authenticate(`Bearer ${createdA2.accessToken}`)).toMatchObject({ userId: userA });
    expect(await service.authenticate(`Bearer ${createdB.accessToken}`)).toMatchObject({ userId: userB });
    expect(await service.revoke(userB, createdA2.grant.id)).toBe(false);
  });

  it("writes a real image to private file storage, reads it back, scopes it, and replays idempotently", async () => {
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const seed = await pool.connect();
    try {
      await seed.query("insert into users (id) values ($1), ($2)", [userId, otherUserId]);
      await seed.query("insert into public.users (id) values ($1), ($2)", [userId, otherUserId]);
    } finally { seed.release(); }
    const createdGrant = await service.create({ userId, client: "muse", label: "image test", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] });
    const otherGrant = await service.create({ userId: otherUserId, client: "muse", label: "foreign image test", scopes: ["wardrobe:read", "images:read"] });
    const db = drizzle(publicPool, { schema: dbSchema });
    const fileStorage = new LocalFileStorageProvider(join(tmpdir(), `wardrobe-agent-${process.pid}`), 15 * 1024 * 1024);
    const assetService = new AssetService(fileStorage, db);
    const mcpAssetInputs: Array<{ assetId: string; userId: string; variant: string }> = [];
    const downloadGarmentImage = assetService.downloadGarmentImage.bind(assetService);
    assetService.downloadGarmentImage = async (input) => {
      mcpAssetInputs.push(input);
      return downloadGarmentImage(input);
    };
    const commandService = new WorkspaceCommandService(db);
    const queryService = new WorkspaceQueryService(db);
    const sessionService = { authenticate: async () => ({ userId, deviceId: "test-device", sessionId: randomUUID() }) } as any;
    const app = Fastify();
    registerPersonalAgentRoutes(app, service, sessionService, queryService, commandService, assetService);
    const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 60, b: 90 } } }).png().toBuffer();
    const mutationId = randomUUID();
    await publicPool.query(
      "insert into sync_mutations (user_id, mutation_id, entity_type, entity_id, operation, status, response_json, payload) values ($1, $2, 'profile', $3, 'create', 'accepted', $4::jsonb, '{}'::jsonb)",
      [userId, mutationId, randomUUID(), JSON.stringify({ status: "committed", entity: { id: "unrelated-profile-receipt" } })],
    );
    const requestPayload = { action: "createGarment", args: { clientMutationId: mutationId, payload: { name: "Muse 测试夹克", category: "outerwear", colors: { mode: "single", primary: "绿色" }, seasons: ["autumn"], styles: [] }, image: { mimeType: "image/png", base64: image.toString("base64"), width: 1, height: 1 } } };
    try {
      const first = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: requestPayload });
      expect(first.statusCode).toBe(200);
      const entity = first.json().data.entity;
      expect(entity.payload.name).toBe("Muse 测试夹克");
      const listed = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: { action: "getGarment", args: { id: entity.id } } });
      const assetId = listed.json().data.data.assetRefs.imageDataUrl.assetId;
      const downloaded = await app.inject({ method: "GET", url: `/api/agent/assets/${assetId}/original/content`, headers: { authorization: `Bearer ${createdGrant.accessToken}` } });
      expect(downloaded.statusCode).toBe(200);
      expect(createHash("sha256").update(downloaded.rawPayload).digest("hex")).toBe(createHash("sha256").update(image).digest("hex"));
      const thumbnail = await app.inject({ method: "GET", url: `/api/agent/assets/${assetId}/thumbnail/content`, headers: { authorization: `Bearer ${createdGrant.accessToken}` } });
      expect(thumbnail.statusCode).toBe(200);
      expect(thumbnail.headers["content-type"]).toContain("image/webp");
      expect(createHash("sha256").update(thumbnail.rawPayload).digest("hex")).not.toBe(createHash("sha256").update(image).digest("hex"));
      const mcpRead = await app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_garment", arguments: { id: entity.id } } } });
      expect(mcpAssetInputs.at(-1)).toEqual({ assetId, variant: "thumbnail", userId });
      expect(mcpRead.statusCode, mcpRead.body).toBe(200);
      expect(mcpRead.json().result.content[1]).toMatchObject({ type: "image", mimeType: "image/webp" });
      const replay = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: requestPayload });
      expect(replay.json().data.entity.id).toBe(entity.id);
      const conflictingContent = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: { action: "createGarment", args: { ...requestPayload.args, payload: { ...requestPayload.args.payload, name: "不同内容" } } } });
      expect(conflictingContent.statusCode).toBe(409);
      const foreignRead = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${otherGrant.accessToken}` }, payload: { action: "getGarment", args: { id: entity.id } } });
      expect(foreignRead.statusCode).toBe(404);
      const foreignImage = await app.inject({ method: "GET", url: `/api/agent/assets/${assetId}/original/content`, headers: { authorization: `Bearer ${otherGrant.accessToken}` } });
      expect(foreignImage.statusCode).toBe(404);
      const foreignMcpImage = await app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: `Bearer ${otherGrant.accessToken}` }, payload: { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "get_garment", arguments: { id: entity.id } } } });
      expect(foreignMcpImage.statusCode).toBe(404);
      const profileId = randomUUID();
      const profileAssetId = randomUUID();
      await publicPool.query("insert into profiles (id, user_id, profile_type, revision, origin_device_id, payload) values ($1, $2, 'agent-test', 1, 'test-device', '{}'::jsonb)", [profileId, userId]);
      await publicPool.query("insert into assets (id, user_id, owner_entity_type, owner_entity_id, origin_device_id, upload_status, payload) values ($1, $2, 'profile', $3, 'test-device', 'uploaded', '{}'::jsonb)", [profileAssetId, userId, profileId]);
      await publicPool.query("insert into asset_bindings (user_id, asset_id, owner_entity_type, owner_entity_id, field_name) values ($1, $2, 'profile', $3, 'imageDataUrl')", [userId, profileAssetId, profileId]);
      const sameUserNonGarmentImage = await app.inject({ method: "GET", url: `/api/agent/assets/${profileAssetId}/original/content`, headers: { authorization: `Bearer ${createdGrant.accessToken}` } });
      expect(sameUserNonGarmentImage.statusCode).toBe(404);
      const assetCount = await publicPool.query("select count(*)::int as count from assets where user_id = $1", [userId]);
      expect(assetCount.rows[0].count).toBe(3);
      const rows = await publicPool.query("select count(*)::int as count from garments where user_id = $1", [userId]);
      expect(rows.rows[0].count).toBe(1);
      const foreign = await app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: `Bearer ${createdGrant.accessToken}` }, payload: { action: "getGarment", args: { id: randomUUID() } } });
      expect(foreign.statusCode).toBe(404);
      await publicPool.query("update garments set deleted_at = now() where id = $1", [entity.id]);
      const deletedGarmentImage = await app.inject({ method: "GET", url: `/api/agent/assets/${assetId}/original/content`, headers: { authorization: `Bearer ${createdGrant.accessToken}` } });
      expect(deletedGarmentImage.statusCode).toBe(404);
    } finally {
      const owned = await publicPool.query("select original_storage_key, thumbnail_storage_key from assets where user_id = $1", [userId]);
      for (const row of owned.rows) for (const key of Object.values(row).filter((value): value is string => typeof value === "string")) await fileStorage.delete(key);
      await publicPool.query("delete from public.users where id in ($1, $2)", [userId, otherUserId]);
      await app.close();
    }
  });
});
