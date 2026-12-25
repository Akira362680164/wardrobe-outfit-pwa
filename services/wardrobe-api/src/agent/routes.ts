import { validateInitialGarmentReview } from "../workspace/garment-review.js";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { GARMENT_CATEGORY_IDS, GARMENT_STATUS_VALUES, COLOR_CATALOG } from "@wardrobe/domain-catalog";
import { WorkspaceCreateCommandSchema, GarmentMeasurementsSchema, GarmentReviewIssuesSchema, GarmentWearProfileSchema, ImageProvenanceSchema } from "@wardrobe/cloud-contracts";
import type { SessionService } from "../auth/session.js";
import { AuthApiError } from "../auth/registrations.js";
import { AssetApiError, type AssetService } from "../assets/service.js";
import { WorkspaceCommandService } from "../workspace/command-service.js";
import type { WorkspaceQueryService } from "../workspace/query-service.js";
import { sendWorkspaceError, WorkspaceApiError } from "../workspace/errors.js";
import { DEFAULT_RELEASE_INFO, getRuntimeGitCommit, getRuntimeReleaseVersion } from "../release-info.js";
import { PersonalAgentGrantService, type AgentScope } from "./grants.js";

import { registerUiRoutes } from "./ui-routes.js";
import { isUiMcpTool, runUiMcpTool, uiMcpTools, jsonSchema } from "./ui-mcp.js";
import { prepareUiImage, stageUiImage } from "./ui-image-write.js";
import { validateGarmentMeasurements, validateGarmentWearProfile } from "../workspace/payload-normalizer.js";
import { AgentWeatherService, type AgentWeatherServiceLike } from "./ui-weather.js";

const ScopeSchema = z.enum(["wardrobe:read", "wardrobe:write", "images:read"]);
const GrantCreateSchema = z.object({ client: z.enum(["muse", "dot"]), label: z.string().trim().min(1).max(80), scopes: z.array(ScopeSchema).min(1).max(3).default(["wardrobe:read"]) });
const ActionSchema = z.object({ action: z.string().min(1).max(80), args: z.record(z.unknown()).default({}) });
const ListArgsSchema = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const IdSchema = z.object({ id: z.string().uuid() });
const ColorEnumSchema = z.enum(COLOR_CATALOG.map(c => c.value) as [string, ...string[]]);
const GarmentColorsSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single"), primary: ColorEnumSchema }).strict(),
  z.object({ mode: z.literal("main_with_accent"), primary: ColorEnumSchema, accents: z.array(ColorEnumSchema).min(1).max(8) }).strict(),
  z.object({ mode: z.literal("multicolor"), primaries: z.array(ColorEnumSchema).min(2).max(8) }).strict(),
]);
const GarmentTempRangeSchema = z.object({
  minC: z.number().finite().min(-100).max(100).optional(),
  maxC: z.number().finite().min(-100).max(100).optional(),
}).strict();
const CreateGarmentPayloadDocSchema = z.object({
  name: z.string().trim().min(1).max(200),
  category: z.enum(GARMENT_CATEGORY_IDS),
  subcategory: z.string().max(100).nullable().optional(),
  colors: GarmentColorsSchema,
  productColorName: z.string().trim().min(1).max(120).nullable().optional(),
  productColorCode: z.string().trim().min(1).max(80).nullable().optional(),
  seasons: z.array(z.string().max(80)).max(30).optional(),
  styles: z.array(z.string().max(80)).max(30).optional(),
  temperatureRange: GarmentTempRangeSchema.nullable().optional(),
  material: z.string().max(300).nullable().optional(),
  price: z.number().finite().nonnegative().max(100000000).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  productUrl: z.string().max(2048).nullable().optional(),
  formality: z.number().finite().optional(),
  warmth: z.number().finite().optional(),
  fitNotes: z.string().max(1000).nullable().optional(),
  status: z.enum(GARMENT_STATUS_VALUES).optional(),
  wornDates: z.array(z.string()).optional(),
  locationId: z.string().min(1).max(200).optional(),
  measurements: GarmentMeasurementsSchema.nullable().optional(),
  wearProfile: GarmentWearProfileSchema.nullable().optional(),
  needsReview: z.boolean().optional(),
  reviewIssues: GarmentReviewIssuesSchema.optional(),
});
const ImageInputSchema = z.object({
  fieldName: z.literal("imageDataUrl").default("imageDataUrl"),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  base64: z.string().min(1).max(12 * 1024 * 1024),
  width: z.number().int().positive().max(12000).optional(),
  height: z.number().int().positive().max(12000).optional(),
  provenance: ImageProvenanceSchema.optional(),
}).strict();

const FORBIDDEN_CREATE_GARMENT_KEYS = new Set([
  "imageDataUrl", "coverImageDataUrl", "primaryImageAssetId", "imageProvenanceByAssetId",
  "referenceOutfitImages", "outfitRealImages", "assetRefs", "assetMutations",
  "originalImageUrl", "thumbnailUrl", "thumbUrl", "originalUrl",
]);
const PROTECTED_LEGACY_PAYLOAD_KEYS = new Set([
  "imageDataUrl", "coverImageDataUrl", "primaryImageAssetId", "imageProvenanceByAssetId",
  "referenceOutfitImages", "outfitRealImages", "originalImageUrl", "thumbnailUrl",
  "thumbUrl", "originalUrl",
]);

function containsDataUri(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value === "string") return /^data:/i.test(value.trim());
  if (Array.isArray(value)) return value.some(item => containsDataUri(item, depth + 1));
  if (typeof value === "object") return Object.values(value).some(item => containsDataUri(item, depth + 1));
  return false;
}

function assertSafeCreateGarmentPayload(payload: Record<string, unknown>) {
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_CREATE_GARMENT_KEYS.has(key)) {
      throw new WorkspaceApiError(422, "invalid_request", `不允许在 payload 中直接传入受保护字段：${key}`);
    }
  }
  if (containsDataUri(payload)) {
    throw new WorkspaceApiError(422, "invalid_request", "不允许在 payload 中内嵌 data: 图片数据");
  }
}

function stripProtectedStrings(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") return /^data:/i.test(value.trim()) ? undefined : value;
  if (Array.isArray(value)) return value.map(item => stripProtectedStrings(item, depth + 1)).filter(item => item !== undefined);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (PROTECTED_LEGACY_PAYLOAD_KEYS.has(k)) continue;
      const cleaned = stripProtectedStrings(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return value;
}

function sanitizeLegacyEntity(entity: unknown, scopes: string[]): unknown {
  if (scopes.includes("images:read") || !entity || typeof entity !== "object") return entity;
  const row = entity as Record<string, unknown>;
  return {
    ...row,
    ...(row.payload && typeof row.payload === "object" ? { payload: stripProtectedStrings(row.payload) } : {}),
    ...("assetRefs" in row ? { assetRefs: {} } : {}),
  };
}

function sanitizeLegacyResponse(value: unknown, scopes: string[]): unknown {
  if (scopes.includes("images:read") || !value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  if ("items" in obj && Array.isArray(obj.items)) {
    return { ...obj, items: obj.items.map(item => sanitizeLegacyEntity(item, scopes)) };
  }
  if ("data" in obj && obj.data && typeof obj.data === "object") {
    return { ...obj, data: sanitizeLegacyEntity(obj.data, scopes) };
  }
  if ("entity" in obj && obj.entity && typeof obj.entity === "object") {
    return { ...obj, entity: sanitizeLegacyEntity(obj.entity, scopes) };
  }
  return obj;
}

function entityHasImages(entity: unknown): boolean {
  if (!entity || typeof entity !== "object") return false;
  const refs = (entity as { assetRefs?: unknown }).assetRefs;
  return Boolean(refs && typeof refs === "object" && Object.keys(refs as Record<string, unknown>).length > 0);
}

/** Actual catalog used by both authenticated backend discovery and the
 * statically packaged owner-private Dot Site facade. */
export function personalAgentMcpTools(scopes:string[]) {
  const canRead=scopes.includes("wardrobe:read");
  const createPayloadSchema = { ...jsonSchema(CreateGarmentPayloadDocSchema), additionalProperties: true };
  const createImageSchema = {
    type: "object",
    required: ["mimeType", "base64"],
    properties: {
      fieldName: { const: "imageDataUrl", type: "string", default: "imageDataUrl" },
      mimeType: { type: "string", enum: ["image/jpeg", "image/png", "image/webp"] },
      base64: { type: "string", minLength: 1, maxLength: 12 * 1024 * 1024 },
      width: { type: "integer", minimum: 1, maximum: 12000 },
      height: { type: "integer", minimum: 1, maximum: 12000 },
      provenance: jsonSchema(ImageProvenanceSchema),
    },
    additionalProperties: false,
  };
  return [
          ...(canRead ? [
            { name: "list_garments", description: "List clothes from the authenticated user's wardrobe.", inputSchema: { type: "object", properties: { cursor: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } } } },
            { name: "get_garment", description: "Read one garment owned by the authenticated user.", inputSchema: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } },
          ] : []),
          ...(canRead && scopes.includes("wardrobe:write") ? [{ name: "create_garment", description: "Save one garment and optional image (requires images:read when image is supplied; clientMutationId must be a UUID) to the authenticated user's wardrobe. Optional payload.measurements: only verified actual finished-garment dimensions in cm, from an exact official product chart for the purchased size or owner-measured; omit unknown values; never use a body sizing chart or infer cm from pixels. Confident intake needs no review flag. Use optional payload.reviewIssues only for genuine wardrobe-relevant uncertainty (field, concrete reason, optional judgment/candidates/candidateDetails and genuine AI estimate only where actually provided, pending status). Unknown optional product metadata is not a review issue.", inputSchema: { type: "object", required: ["clientMutationId", "payload"], properties: { clientMutationId: { type: "string", format: "uuid" }, payload: createPayloadSchema, image: createImageSchema } } }] : []),
          ...uiMcpTools(scopes),
        ];
}

export function registerPersonalAgentRoutes(
  app: FastifyInstance,
  grants: PersonalAgentGrantService,
  session: SessionService | null,
  query: WorkspaceQueryService,
  command: WorkspaceCommandService,
  assets: AssetService,
  options: { manageBySession?: boolean; weather?:AgentWeatherServiceLike } = {},
) {
  let service:AgentWeatherServiceLike|undefined=options.weather;
  const weather:AgentWeatherServiceLike={
    today:(...args)=>(service??=new AgentWeatherService({approvedOwnersOnly:grants.approvedOwnersOnly})).today(...args),
    search:(...args)=>(service??=new AgentWeatherService({approvedOwnersOnly:grants.approvedOwnersOnly})).search(...args),
    listOverrides:(...args)=>(service??=new AgentWeatherService({approvedOwnersOnly:grants.approvedOwnersOnly})).listOverrides(...args),
    set:(...args)=>(service??=new AgentWeatherService({approvedOwnersOnly:grants.approvedOwnersOnly})).set(...args),
  };
  registerUiRoutes(app, grants, assets, weather);
  if (options.manageBySession !== false && session) {
    app.post("/api/agent/grants", async (request, reply) => {
      try {
        const owner = await session.authenticate(request.headers.authorization);
        const body = GrantCreateSchema.parse(request.body);
        const scopes = body.scopes as AgentScope[];
        if (!scopes.includes("wardrobe:read")) return reply.code(400).send({ code: "invalid_request", message: "个人授权必须包含 wardrobe:read" });
        const created = await grants.create({ userId: owner.userId, client: body.client, label: body.label, scopes });
        reply.header("Cache-Control", "no-store");
        return reply.code(201).send(created);
      } catch (error) { return authError(reply, error); }
    });
    app.get("/api/agent/grants", async (request, reply) => {
      try {
        const owner = await session.authenticate(request.headers.authorization);
        reply.header("Cache-Control", "no-store");
        return { items: await grants.list(owner.userId) };
      } catch (error) { return authError(reply, error); }
    });
    app.delete("/api/agent/grants/:id", async (request, reply) => {
      try {
        const owner = await session.authenticate(request.headers.authorization);
        const { id } = IdSchema.parse(request.params);
        if (!await grants.revoke(owner.userId, id)) return reply.code(404).send({ code: "not_found", message: "授权不存在或已撤销" });
        return { status: "revoked", id };
      } catch (error) { return authError(reply, error); }
    });

  }

  app.get("/api/sync-version", async (request, reply) => {
    const grant = await authorize(request.headers.authorization, grants, reply, "wardrobe:read");
    if (!grant) return;
    reply.header("Cache-Control", "no-store");
    const syncVersion = await query.serverRevision(grant.userId);
    return { syncVersion, updatedAt: new Date().toISOString() };
  });

  app.post("/api/agent/actions", { bodyLimit: 18 * 1024 * 1024 }, async (request, reply) => {
    try {
      const grant = await authorize(request.headers.authorization, grants, reply, undefined);
      if (!grant) return;
      const body = ActionSchema.parse(request.body);
      const requestId = typeof request.headers["x-wardrobe-request-id"] === "string" ? request.headers["x-wardrobe-request-id"] : undefined;
      const userId = grant.userId;
      const result = await runAction(body.action, body.args, grant.scopes, {
        userId, grantId: grant.id, grants, query, command, assets, requestId,
      });
      reply.header("Cache-Control", "no-store");
      return { data: result };
    } catch (error) { return sendAgentError(reply, error); }
  });

  app.get("/api/agent/assets/:assetId/:variant/content", async (request, reply) => {
    const grant = await authorize(request.headers.authorization, grants, reply, ["wardrobe:read", "images:read"]);
    if (!grant) return;
    try {
      const params = z.object({ assetId: z.string().uuid(), variant: z.enum(["original", "thumbnail"]) }).parse(request.params);
      const content = await assets.downloadGarmentImage({ ...params, userId: grant.userId });
      return reply.type(content.mimeType).header("Content-Length", content.sizeBytes)
        .header("Cache-Control", "private, no-store").header("ETag", `"sha256-${content.sha256}"`).send(content.stream);
    } catch (error) { return sendAgentError(reply, error); }
  });

  app.post("/wardrobe/mcp", { bodyLimit: 18 * 1024 * 1024 }, async (request, reply) => {
    reply.header("Cache-Control","private, no-store");
    try {
      const grant = await authorize(request.headers.authorization, grants, reply, undefined);
      if (!grant) return;
      const rpc = z.object({ jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.record(z.unknown()).optional() }).parse(request.body);
      if (rpc.method.startsWith("notifications/")) return reply.code(202).send();
      if (rpc.method === "initialize") return { jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "wardrobe-cloud", version: "1.0.0" } } };
      if (rpc.method === "ping") return { jsonrpc: "2.0", id: rpc.id, result: {} };
      if (rpc.method === "tools/list") {
        return { jsonrpc: "2.0", id: rpc.id, result: { tools: personalAgentMcpTools(grant.scopes) } };
      }
      if (rpc.method !== "tools/call") return { jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } };
      const params = z.object({ name: z.string(), arguments: z.record(z.unknown()).default({}) }).parse(rpc.params ?? {});
      const mode=request.headers["x-wardrobe-ui-mode"]==="dot"?"dot":"muse";
      if(isUiMcpTool(params.name)) {
        const result=await runUiMcpTool(grants,grant,assets,mode,params.name,params.arguments,weather);
        return {jsonrpc:"2.0",id:rpc.id,result};
      }
      const context = { userId: grant.userId, grantId: grant.id, grants, query, command, assets };
      const value = await runTool(params.name, params.arguments, grant.scopes, context);
      const content: Array<Record<string, unknown>> = [{ type: "text", text: JSON.stringify(value) }];
      if (params.name === "get_garment" && grant.scopes.includes("images:read")) {
        const image = await readGarmentImage(value, context);
        if (image) content.push({ type: "image", data: image.data, mimeType: image.mimeType });
      }
      return { jsonrpc: "2.0", id: rpc.id, result: { content, structuredContent: value, isError: false } };
    } catch (error) {
      if (error instanceof AssetApiError) return reply.code(error.statusCode).send({ jsonrpc: "2.0", id: rpcId(request.body), error: { code: -32000, message: error.statusCode >= 500 ? "Wardrobe image service temporarily unavailable" : error.message, ...(error.statusCode < 500 ? { data: { code: error.code } } : {}) } });
      if (error instanceof WorkspaceApiError) return reply.code(error.statusCode).send({ jsonrpc: "2.0", id: rpcId(request.body), error: { code: -32000, message: error.message, data: { code: error.code } } });
      if (error instanceof z.ZodError) return reply.code(400).send({ jsonrpc: "2.0", id: rpcId(request.body), error: { code: -32602, message: "Invalid request" } });
      return reply.code(500).send({ jsonrpc: "2.0", id: rpcId(request.body), error: { code: -32603, message: "Wardrobe service temporarily unavailable" } });
    }
  });
}

type Context = { userId: string; grantId: string; grants: PersonalAgentGrantService; query: WorkspaceQueryService; command: WorkspaceCommandService; assets: AssetService; requestId?: string };
async function runAction(action: string, args: Record<string, unknown>, scopes: string[], context: Context): Promise<unknown> {
  if (action === "getConnectionStatus") {
    requireScope(scopes, "wardrobe:read");
    return {
      mode: "online",
      connected: true,
      scopes,
      syncVersion: await context.query.serverRevision(context.userId),
      lastSyncedAt: new Date().toISOString(),
      releaseVersion: getRuntimeReleaseVersion(),
      gitCommit: getRuntimeGitCommit(),
      toolCount: personalAgentMcpTools(scopes).length,
      fullToolCount: personalAgentMcpTools(["wardrobe:read", "wardrobe:write", "images:read"]).length,
      minClientVersion: DEFAULT_RELEASE_INFO.minClientVersion,
      skillVersion: DEFAULT_RELEASE_INFO.skillVersion,
    };
  }
  if (action === "getSyncVersion") {
    requireScope(scopes, "wardrobe:read");
    return { syncVersion: await context.query.serverRevision(context.userId), updatedAt: new Date().toISOString() };
  }
  if (action === "createGarment") {
    requireScope(scopes, "wardrobe:read");
    requireScope(scopes, "wardrobe:write");
    const input = z.object({ clientMutationId: z.string().uuid(), payload: z.record(z.unknown()), image: ImageInputSchema.optional() }).parse(args);
    if (input.image) requireScope(scopes, "images:read");
    assertSafeCreateGarmentPayload(input.payload);
    const requiredScopes: AgentScope[] = input.image ? ["wardrobe:read", "wardrobe:write", "images:read"] : ["wardrobe:read", "wardrobe:write"];
    const rawImageBytes = input.image ? Buffer.from(input.image.base64, "base64") : undefined;
    if (rawImageBytes && (!rawImageBytes.length || rawImageBytes.length > 8 * 1024 * 1024)) {
      throw new WorkspaceApiError(422, "invalid_request", "图片大小必须在 8 MiB 以内");
    }
    const rawDigest = rawImageBytes ? createHash("sha256").update(rawImageBytes).digest("hex") : undefined;
    const mutationId = deriveAgentMutationId(context.grantId, input.clientMutationId);
    const requestHash = createHash("sha256").update(canonicalJson({
      action: "createGarment",
      payload: input.payload,
      image: input.image && rawDigest ? { fieldName: input.image.fieldName, mimeType: input.image.mimeType, sha256: rawDigest, ...(input.image.provenance ? { provenance: input.image.provenance } : {}) } : null,
    })).digest("hex");

    // Check historical completed receipt BEFORE stricter new image parsing so
    // valid legacy retries replay safely without re-uploading or failing.
    const priorMutation = context.grants.getMutation ? await context.grants.getMutation(context.grantId, input.clientMutationId) : null;
    if (priorMutation) {
      if (priorMutation.requestHash !== requestHash) {
        throw new WorkspaceApiError(409, "mutation_conflict", "此 clientMutationId 已用于另一份衣物内容");
      }
      const replayed = await context.command.mutationResult(context.userId, priorMutation.mutationId);
      if (replayed) {
        const replayScopes: AgentScope[] = (input.image || entityHasImages(replayed.entity)) ? ["wardrobe:read", "wardrobe:write", "images:read"] : ["wardrobe:read", "wardrobe:write"];
        if (!await context.grants.isActive(context.userId, context.grantId, replayScopes)) {
          throw new WorkspaceApiError(401, "auth", "授权无效或已撤销");
        }
        return sanitizeLegacyResponse(replayed, scopes);
      }
    }

    // Reject invalid measurements, wearProfile, review metadata, or disallowed provenance
    // before expensive image decoding or staging.
    validateGarmentMeasurements(input.payload.measurements);
    validateGarmentWearProfile(input.payload.wearProfile);
    validateInitialGarmentReview(input.payload);
    if (input.image?.provenance?.kind === "ai_generated_outfit") {
      throw new WorkspaceApiError(422, "invalid_request", "单品图不能标作AI套装");
    }
    if (!await context.grants.isActive(context.userId, context.grantId, requiredScopes)) {
      throw new WorkspaceApiError(401, "auth", "授权无效或已撤销");
    }

    const deviceId = `agent:${context.grantId}`;
    let stagedSessionId: string | undefined;
    try {
      let assetMutations: Array<{ kind: "create_or_replace"; fieldName: string; temporaryAssetIds: string[] }> = [];
      const commandPayload = { ...input.payload };
      if (input.image) {
        const prepared = await prepareUiImage({ mimeType: input.image.mimeType, base64: input.image.base64, provenance: input.image.provenance });
        const session = await context.assets.createTemporarySession({ userId: context.userId, deviceId, clientMutationId: mutationId, entityType: "garment", slots: [
          { fieldName: input.image.fieldName, variant: "original", sha256: prepared.digest, mimeType: input.image.mimeType, sizeBytes: prepared.bytes.length, width: prepared.width, height: prepared.height },
          { fieldName: input.image.fieldName, variant: "thumbnail", sha256: prepared.thumbnailDigest, mimeType: "image/webp", sizeBytes: prepared.thumbnail.length, width: prepared.thumbWidth, height: prepared.thumbHeight, ...(prepared.foregroundBox ? { foregroundBox: prepared.foregroundBox } : {}) },
        ] });
        stagedSessionId = session.sessionId;
        if (session.assets.length !== 2) throw new WorkspaceApiError(500, "server", "图片会话创建失败", true);
        for (const imageAsset of session.assets) {
          const variantBytes = imageAsset.variant === "thumbnail" ? prepared.thumbnail : prepared.bytes;
          const variantMimeType = imageAsset.variant === "thumbnail" ? "image/webp" : input.image.mimeType;
          await context.assets.uploadTemporary({ sessionId: session.sessionId, assetId: imageAsset.assetId, bytes: variantBytes, mimeType: variantMimeType, userId: context.userId, requestId: context.requestId });
        }
        assetMutations = [{ kind: "create_or_replace", fieldName: input.image.fieldName, temporaryAssetIds: session.assets.map((asset) => asset.assetId) }];
        if (input.image.provenance) {
          const original = session.assets.find(a => a.variant === "original");
          if (!original) throw new WorkspaceApiError(500, "server", "图片原图槽缺失");
          commandPayload.imageProvenanceByAssetId = { [original.assetId]: input.image.provenance };
        }
      }
      if (!await context.grants.recordMutation({ grantId: context.grantId, clientMutationId: input.clientMutationId, mutationId, requestHash })) {
        throw new WorkspaceApiError(409, "mutation_conflict", "此 clientMutationId 已用于另一份衣物内容");
      }
      const existing = await context.command.mutationResult(context.userId, mutationId);
      if (existing) {
        const replayScopes: AgentScope[] = (input.image || entityHasImages(existing.entity)) ? ["wardrobe:read", "wardrobe:write", "images:read"] : ["wardrobe:read", "wardrobe:write"];
        if (!await context.grants.isActive(context.userId, context.grantId, replayScopes)) {
          throw new WorkspaceApiError(401, "auth", "授权无效或已撤销");
        }
        return sanitizeLegacyResponse(existing, scopes);
      }
      const commandInput = WorkspaceCreateCommandSchema.parse({ clientMutationId: mutationId, payload: commandPayload, assetMutations });
      const result = context.grants.authorizeTransaction
        ? await context.grants.authorizeTransaction(
            { id: context.grantId, userId: context.userId },
            true,
            async tx => {
              await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-create:${context.grantId}:${input.clientMutationId}`}, 0))`);
              const txCommand = new WorkspaceCommandService(tx);
              const alreadyCommitted = await txCommand.mutationResult(context.userId, mutationId);
              if (alreadyCommitted) return alreadyCommitted;
              return txCommand.create({ resource: "garments", command: commandInput, userId: context.userId, deviceId, requestId: context.requestId });
            },
            Boolean(input.image),
          )
        : await (async () => {
            if (!await context.grants.isActive(context.userId, context.grantId, requiredScopes)) {
              throw new WorkspaceApiError(401, "auth", "授权无效或已撤销");
            }
            return context.command.create({ resource: "garments", command: commandInput, userId: context.userId, deviceId, requestId: context.requestId });
          })();
      return sanitizeLegacyResponse(result, scopes);
    } finally {
      if (stagedSessionId && typeof context.assets.abandonTemporarySession === "function") {
        await context.assets.abandonTemporarySession({ sessionId: stagedSessionId, userId: context.userId }).catch(() => {});
      }
    }
  }
  requireScope(scopes, "wardrobe:read");
  if (action === "getToday") {
    const date = z.object({ date: z.string().date().optional() }).parse(args).date ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
    const [plans, wearEvents] = await Promise.all([
      context.query.list({ resource: "outfit-plans", userId: context.userId, startDate: date, endDate: date, limit: 100, requestId: context.requestId }),
      context.query.list({ resource: "wear-events", userId: context.userId, startDate: date, endDate: date, limit: 100, requestId: context.requestId }),
    ]);
    return { date, plans: plans.items, wearEvents: wearEvents.items, syncVersion: Math.max(plans.serverRevision, wearEvents.serverRevision) };
  }
  if (action === "listGarments") return sanitizeLegacyResponse(await context.query.list({ resource: "garments", userId: context.userId, ...ListArgsSchema.parse(args), requestId: context.requestId }), scopes);
  if (action === "getGarment") return sanitizeLegacyResponse(await context.query.detail({ resource: "garments", ...IdSchema.parse(args), userId: context.userId, requestId: context.requestId }), scopes);
  if (action === "listOutfits") return sanitizeLegacyResponse(await context.query.list({ resource: "outfits", userId: context.userId, limit: 100, requestId: context.requestId }), scopes);
  if (action === "getOutfit") return sanitizeLegacyResponse(await context.query.detail({ resource: "outfits", ...IdSchema.parse(args), userId: context.userId, requestId: context.requestId }), scopes);
  throw new WorkspaceApiError(404, "not_found", "未知的 Muse 衣橱操作");
}

async function readGarmentImage(value: unknown, context: Context): Promise<{ data: string; mimeType: string } | null> {
  if (!value || typeof value !== "object" || !("data" in value)) return null;
  const entity = (value as { data?: unknown }).data;
  if (!entity || typeof entity !== "object" || !("assetRefs" in entity)) return null;
  const refs = (entity as { assetRefs?: unknown }).assetRefs;
  if (!refs || typeof refs !== "object") return null;
  const ref = (refs as Record<string, unknown>).imageDataUrl as { assetId?: unknown; variants?: unknown } | undefined;
  if (!ref || typeof ref.assetId !== "string" || !Array.isArray(ref.variants)) return null;
  const variants = ref.variants.filter((variant): variant is string => typeof variant === "string");
  if (!variants.length) return null;
  const variant = variants.includes("thumbnail") ? "thumbnail" : "original";
  const file = await context.assets.downloadGarmentImage({ assetId: ref.assetId, variant, userId: context.userId });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of file.stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > 6 * 1024 * 1024) throw new WorkspaceApiError(413, "image_upload", "MCP 原工具图片超过内联上限，请使用 getWardrobeImage 分块读取");
    chunks.push(bytes);
  }
  return { data: Buffer.concat(chunks).toString("base64"), mimeType: file.mimeType };
}

async function runTool(name: string, args: Record<string, unknown>, scopes: string[], context: Context) {
  if (name === "list_garments") return runAction("listGarments", args, scopes, context);
  if (name === "get_garment") return runAction("getGarment", args, scopes, context);
  if (name === "create_garment") return runAction("createGarment", args, scopes, context);
  throw new WorkspaceApiError(404, "not_found", "未知的衣橱工具");
}
function requireScope(scopes: string[], scope: AgentScope) {
  if (!scopes.includes(scope)) throw new WorkspaceApiError(403, "auth", "此授权缺少所需权限");
}
async function authorize(authorization: string | undefined, grants: PersonalAgentGrantService, reply: any, scopes?: AgentScope | AgentScope[]) {
  const grant = await grants.authenticate(authorization);
  if (!grant) { reply.code(401).send({ code: "not_connected", message: "授权无效或已撤销" }); return null; }
  const requiredScopes = scopes ? Array.isArray(scopes) ? scopes : [scopes] : [];
  const missingScope = requiredScopes.find((scope) => !grant.scopes.includes(scope));
  if (missingScope) {
    reply.code(403).send({ code: "forbidden", message: `此授权缺少 ${missingScope} 权限` });
    return null;
  }
  return grant;
}

function deriveAgentMutationId(grantId: string, clientMutationId: string): string {
  const bytes = createHash("sha256").update(`muse:createGarment:v1:${grantId}:${clientMutationId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
function sendAgentError(reply: any, error: unknown) {
  if (error instanceof AssetApiError) return reply.code(error.statusCode).send({ code: error.statusCode >= 500 ? "asset_service_unavailable" : error.code, message: error.statusCode >= 500 ? "衣橱图片服务暂时不可用" : error.message, retryable: error.statusCode >= 500 });
  if (error instanceof WorkspaceApiError || error instanceof AuthApiError || error instanceof z.ZodError) return sendWorkspaceError(reply, error);
  return reply.code(500).send({ code: "server", message: "衣橱服务暂时不可用", retryable: true });
}

function authError(reply: any, error: unknown) {
  if (error instanceof Error && "statusCode" in error) return reply.code(Number((error as { statusCode: number }).statusCode)).send({ code: "auth", message: error.message });
  return reply.code(400).send({ code: "invalid_request", message: "请求无效" });
}
function rpcId(value: unknown): string | number | undefined {
  if (!value || typeof value !== "object" || !("id" in value)) return undefined;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}
