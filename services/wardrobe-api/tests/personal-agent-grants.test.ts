import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { Readable } from "node:stream";
import sharp from "sharp";
import { registerPersonalAgentRoutes } from "../src/agent/routes.js";
import type { PersonalAgentGrantService } from "../src/agent/grants.js";

const userA = "10000000-0000-4000-8000-000000000001";
const userB = "10000000-0000-4000-8000-000000000002";
const garment = "20000000-0000-4000-8000-000000000001";
const grantA = { id: "30000000-0000-4000-8000-000000000001", userId: userA, client: "muse", label: "Muse A", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] };
const grantB = { id: "30000000-0000-4000-8000-000000000002", userId: userB, client: "muse", label: "Muse B", scopes: ["wardrobe:read", "wardrobe:write", "images:read"] };

function harness() {
  const active = new Map([["a", grantA], ["b", grantB]]);
  const grants = {
    authenticate: vi.fn(async (header?: string) => header === "Bearer a" ? active.get("a") ?? null : header === "Bearer b" ? active.get("b") ?? null : null),
    isActive: vi.fn(async (userId: string, grantId: string) => [...active.values()].some((grant) => grant.userId === userId && grant.id === grantId)),
    recordMutation: vi.fn(async () => true),
    revoke: vi.fn(async (uid: string, id: string) => {
      const key = id === grantA.id ? "a" : "b";
      if (active.get(key)?.userId !== uid) return false;
      active.delete(key); return true;
    }),
    create: vi.fn(), list: vi.fn(),
  } as unknown as PersonalAgentGrantService;
  const session = { authenticate: vi.fn(async (auth?: string) => {
    if (auth === "Bearer owner-a") return { userId: userA };
    if (auth === "Bearer owner-b") return { userId: userB };
    throw Object.assign(new Error("unauthorized"), { statusCode: 401 });
  }) } as never;
  const query = {
    serverRevision: vi.fn(async (uid: string) => uid === userA ? 11 : 22),
    list: vi.fn(async (args: any) => ({ items: [{ id: garment, userId: args.userId }], serverRevision: await (async () => args.userId === userA ? 11 : 22)() })),
    detail: vi.fn(async (args: any) => ({ data: { id: args.id, userId: args.userId, assetRefs: { imageDataUrl: { assetId: "50000000-0000-4000-8000-000000000001", variants: ["original", "thumbnail"] } } } })),
  } as any;
  const command = { mutationResult: vi.fn(async () => null), create: vi.fn(async (args: any) => ({ status: "committed", entity: { id: garment, userId: args.userId, assetMutations: args.command.assetMutations } })) } as any;
  const assets = {
    createTemporarySession: vi.fn(async () => ({ sessionId: "40000000-0000-4000-8000-000000000001", assets: [
      { assetId: "50000000-0000-4000-8000-000000000001", variant: "original" },
      { assetId: "50000000-0000-4000-8000-000000000002", variant: "thumbnail" },
    ] })),
    uploadTemporary: vi.fn(async () => ({ status: "uploaded" })),
    downloadGarmentImage: vi.fn(async () => ({ mimeType: "image/png", sizeBytes: 3, sha256: "abc", stream: Readable.from([Buffer.from("png")]) })),
  } as any;
  const app = Fastify();
  registerPersonalAgentRoutes(app, grants, session, query, command, assets);
  return { app, grants, active, query, command, assets, session };
}

describe("personal Muse grants", () => {
  it("returns a newly created token once to its account owner and stores selected scopes", async () => {
    const h = harness();
    const created = { grant: { id: grantA.id, client: "muse", label: "Muse test", scopes: ["wardrobe:read"] }, accessToken: "one-time-secret" };
    vi.mocked(h.grants.create).mockResolvedValueOnce(created as any);
    const response = await h.app.inject({ method: "POST", url: "/api/agent/grants", headers: { authorization: "Bearer owner-a" }, payload: { client: "muse", label: "Muse test", scopes: ["wardrobe:read"] } });
    expect(response.statusCode).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual(created);
    expect(h.grants.create).toHaveBeenCalledWith({ userId: userA, client: "muse", label: "Muse test", scopes: ["wardrobe:read"] });
    const missingRead = await h.app.inject({ method: "POST", url: "/api/agent/grants", headers: { authorization: "Bearer owner-a" }, payload: { client: "muse", label: "Write only", scopes: ["wardrobe:write"] } });
    expect(missingRead.statusCode).toBe(400);
    const listed = await h.app.inject({ method: "GET", url: "/api/agent/grants", headers: { authorization: "Bearer owner-a" } });
    expect(listed.body).not.toContain("one-time-secret");
    await h.app.close();
  });

  it("authenticates, scopes each user, revokes one token, and protects version/actions", async () => {
    const h = harness();
    const bad = await h.app.inject({ method: "GET", url: "/api/sync-version" });
    expect(bad.statusCode).toBe(401);
    const a = await h.app.inject({ method: "GET", url: "/api/sync-version", headers: { authorization: "Bearer a" } });
    const b = await h.app.inject({ method: "GET", url: "/api/sync-version", headers: { authorization: "Bearer b" } });
    expect(a.statusCode).toBe(200); expect(a.json().syncVersion).toBe(11);
    expect(b.statusCode).toBe(200); expect(b.json().syncVersion).toBe(22);
    const list = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer b" }, payload: { action: "listGarments" } });
    expect(list.json().data.items[0].userId).toBe(userB);
    const foreign = await h.app.inject({ method: "DELETE", url: `/api/agent/grants/${grantB.id}`, headers: { authorization: "Bearer owner-a" } });
    expect(foreign.statusCode).toBe(404); expect(h.active.has("b")).toBe(true);
    const own = await h.app.inject({ method: "DELETE", url: `/api/agent/grants/${grantA.id}`, headers: { authorization: "Bearer owner-a" } });
    expect(own.statusCode).toBe(200);
    const revoked = await h.app.inject({ method: "GET", url: "/api/sync-version", headers: { authorization: "Bearer a" } });
    expect(revoked.statusCode).toBe(401);
    const independent = await h.app.inject({ method: "GET", url: "/api/sync-version", headers: { authorization: "Bearer b" } });
    expect(independent.statusCode).toBe(200);
    await h.app.close();
  });

  it("uses a restricted MCP tool list and saves optional image in the authenticated user scope", async () => {
    const h = harness();
    const list = await h.app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer a" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    const tools=list.json().result.tools;
    expect(tools.slice(0,3).map((x:any)=>x.name)).toEqual(["list_garments","get_garment","create_garment"]);
    expect(tools).toHaveLength(46); // 3 legacy + 42 UI/weather/profile/observation + getWardrobeImage
    expect(tools.find((x:any)=>x.name==="getSyncVersion").annotations.readOnlyHint).toBe(true);
    expect(tools.find((x:any)=>x.name==="deleteGarment").annotations).toMatchObject({readOnlyHint:false,destructiveHint:true,idempotentHint:true});
    const garmentRead = await h.app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer a" }, payload: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_garment", arguments: { id: garment } } } });
    expect(garmentRead.json().result.content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: "cG5n" });
    const sampleImage = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 20, g: 60, b: 90 } } }).png().toBuffer();
    const created = await h.app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer a" }, payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_garment", arguments: { clientMutationId: garment, payload: { name: "测试夹克" }, image: { mimeType: "image/png", base64: sampleImage.toString("base64") } } } } });
    expect(created.statusCode).toBe(200);
    expect(h.assets.createTemporarySession).toHaveBeenCalledWith(expect.objectContaining({ userId: userA, entityType: "garment" }));
    expect(h.assets.uploadTemporary).toHaveBeenCalledWith(expect.objectContaining({ userId: userA }));
    expect(h.command.create).toHaveBeenCalledWith(expect.objectContaining({ userId: userA, deviceId: `agent:${grantA.id}` }));
    const firstCommand = vi.mocked(h.command.create).mock.calls[0]?.[0] as any;
    expect(firstCommand.command.clientMutationId).not.toBe(garment);
    expect(h.assets.createTemporarySession).toHaveBeenCalledWith(expect.objectContaining({ clientMutationId: firstCommand.command.clientMutationId }));
    vi.mocked(h.grants.recordMutation).mockResolvedValueOnce(false);
    const collision = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer a" }, payload: { action: "createGarment", args: { clientMutationId: garment, payload: { name: "Different content" } } } });
    expect(collision.statusCode).toBe(409);
    expect(h.command.create).toHaveBeenCalledTimes(1);
    const readonlyApp = Fastify();
    const readonlyGrant = { ...grantA, scopes: ["wardrobe:read"] };
    const readonlyGrants = { authenticate: vi.fn(async (header?: string) => header === "Bearer read-only" ? readonlyGrant : null) } as unknown as PersonalAgentGrantService;
    registerPersonalAgentRoutes(readonlyApp, readonlyGrants, h.session, {} as any, {} as any, {} as any);
    const readonlyTools = await readonlyApp.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer read-only" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    const readTools=readonlyTools.json().result.tools;
    expect(readTools.slice(0,2).map((x:any)=>x.name)).toEqual(["list_garments","get_garment"]);
    expect(readTools).toHaveLength(18); // weather search + listWeatherOverrides + getWardrobeProfile added to read catalog
    expect(readTools.slice(2).every((x:any)=>x.annotations.readOnlyHint)).toBe(true);
    const forbidden = await readonlyApp.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer read-only" }, payload: { action: "createGarment", args: { clientMutationId: garment, payload: { name: "x" } } } });
    expect(forbidden.statusCode).toBe(403);
    await readonlyApp.close();
    await h.app.close();
  });

  it("keeps internal service error details out of Agent responses", async () => {
    const h = harness();
    h.query.list.mockRejectedValueOnce(new Error("SQL secret-user-payload"));
    const action = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer a" }, payload: { action: "listGarments" } });
    expect(action.statusCode).toBe(500);
    expect(action.body).not.toContain("secret-user-payload");
    h.query.detail.mockRejectedValueOnce(new Error("SQL secret-user-payload"));
    const mcp = await h.app.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer a" }, payload: { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "get_garment", arguments: { id: garment } } } });
    expect(mcp.statusCode).toBe(500);
    expect(mcp.body).not.toContain("secret-user-payload");
    await h.app.close();
  });

  it("returns 403 for missing scopes and rechecks write authorization before commit", async () => {
    const h = harness();
    const noReadGrant = { ...grantA, scopes: ["wardrobe:write"] };
    vi.mocked(h.grants.authenticate).mockResolvedValueOnce(noReadGrant as any);
    const version = await h.app.inject({ method: "GET", url: "/api/sync-version", headers: { authorization: "Bearer a" } });
    expect(version.statusCode).toBe(403);
    vi.mocked(h.grants.authenticate).mockResolvedValueOnce(noReadGrant as any);
    const syncAction = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer a" }, payload: { action: "getSyncVersion" } });
    expect(syncAction.statusCode).toBe(403);
    vi.mocked(h.grants.authenticate).mockResolvedValueOnce(noReadGrant as any);
    const createWithoutRead = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer a" }, payload: { action: "createGarment", args: { clientMutationId: garment, payload: { name: "Write only" } } } });
    expect(createWithoutRead.statusCode).toBe(403);
    vi.mocked(h.grants.authenticate).mockResolvedValueOnce({ ...grantA, scopes: ["wardrobe:read"] } as any);
    const image = await h.app.inject({ method: "GET", url: "/api/agent/assets/50000000-0000-4000-8000-000000000001/original/content", headers: { authorization: "Bearer a" } });
    expect(image.statusCode).toBe(403);
    vi.mocked(h.grants.isActive).mockResolvedValueOnce(false);
    const create = await h.app.inject({ method: "POST", url: "/api/agent/actions", headers: { authorization: "Bearer a" }, payload: { action: "createGarment", args: { clientMutationId: garment, payload: { name: "Late revoke" } } } });
    expect(create.statusCode).toBe(401);
    expect(h.command.create).not.toHaveBeenCalled();
    const noReadApp = Fastify();
    const noReadGrants = { authenticate: vi.fn(async () => noReadGrant) } as any;
    registerPersonalAgentRoutes(noReadApp, noReadGrants, h.session, {} as any, {} as any, {} as any);
    const tools = await noReadApp.inject({ method: "POST", url: "/wardrobe/mcp", headers: { authorization: "Bearer no-read" }, payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    expect(tools.json().result.tools).toEqual([]);
    await noReadApp.close();
    await h.app.close();
  });
});
