import { applyGarmentReviewPatch } from "../workspace/garment-review.js";
import { GarmentObservationStoredSchema } from "../workspace/payload-normalizer.js";
import { z } from "zod";
import { agentImageInput, type StagedUiImage } from "./ui-image-write.js";
import {
  GarmentMeasurementsSchema,
  GarmentObservationInputSchema,
  GarmentReviewIssuesSchema,
  GarmentWearProfilePatchSchema,
  ImageProvenanceSchema,
  MAX_OBSERVATIONS_PER_GARMENT,
  ObservationSentimentSchema,
  ObservationTopicSchema,
  OutfitLayoutMembersSchema,
  WardrobePreferenceProfilePatchSchema,
  WardrobePreferenceProfileType,
  WeatherLocationRefSchema,
  type GarmentObservation,
  type OutfitLayoutMember,
  type WorkspaceAssetMutation,
  type WorkspaceCommandResponse,
  type WorkspaceEntity,
} from "@wardrobe/cloud-contracts";
import { GARMENT_CATEGORY_IDS, GARMENT_STATUS_VALUES, COLOR_CATALOG, normalizeSubcategoryForCategory, normalizeSeasonList, normalizeStyleList } from "@wardrobe/domain-catalog";
import type { WorkspaceCommandService } from "../workspace/command-service.js";
import { WorkspaceApiError } from "../workspace/errors.js";
import type { WorkspaceResource } from "../workspace/query-service.js";
import { readUiAction, hasPackingList, imageMetadataField, resolveUiGarmentIds, visibleFields, visibleUiAsset, type UiReadContext } from "./ui-read.js";

export const UI_WRITE_ACTIONS = [
  "updateGarment", "deleteGarment", "setPrimaryImage", "deleteGarmentImage", "adoptRecommendation",
  "markWorn", "cancelWorn", "swapBackup", "removePlan", "togglePackingItem", "updateOutfit",
  "deleteOutfit", "updateWishlistItem", "setWishlistStatus", "deleteWishlistItem", "appendGarmentImage", "createOutfit", "createWishlistItem", "upsertPackingList", "deletePackingList", "updateImageProvenance", "setDailyRecommendations",
  "updateWardrobeProfile", "recordGarmentObservation", "updateGarmentObservation",
] as const;
type Ctx = UiReadContext & { command: WorkspaceCommandService; stepId: (step: string) => string; deviceId: string; stagedImage?:StagedUiImage };
type Dict = Record<string, unknown>;
const id = z.string().uuid();
const revision = z.number().int().positive();
const date = z.string().date();
const clientMutationId = z.string().min(1).max(160).regex(/^[A-Za-z0-9._:-]+$/);
const name = z.string().trim().min(1).max(200);
const note = z.string().max(4000);
const color = z.enum(COLOR_CATALOG.map(c=>c.value) as [string,...string[]]);
const colors = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("single"), primary: color }).strict(),
  z.object({ mode: z.literal("main_with_accent"), primary: color, accents: z.array(color).min(1).max(8) }).strict(),
  z.object({ mode: z.literal("multicolor"), primaries: z.array(color).min(2).max(8) }).strict(),
]);
const temp = z.object({ minC: z.number().finite().min(-100).max(100).optional(), maxC: z.number().finite().min(-100).max(100).optional() }).strict()
  .refine(v => v.minC === undefined || v.maxC === undefined || v.minC <= v.maxC);
const textArray = z.array(z.string().max(80)).max(30);
const publicProductUrl=z.string().trim().max(2048).regex(/^https:\/\/[^\s]+$/).refine(v=>{
  try{const u=new URL(v);return !u.username&&!u.password&&u.protocol==="https:"&&
    ![...u.searchParams.keys()].some(k=>/token|password|credential|secret|session|signature|auth|key/i.test(k))&&!/token|password|credential|secret|session|signature/i.test(u.hash);}
  catch{return false;}
});
const styleAdviceSchema=z.object({
  summary:z.string().trim().min(1).max(1000),
  scenes:z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  pairingTips:z.array(z.string().trim().min(1).max(400)).max(10).default([]),
  avoidTips:z.array(z.string().trim().min(1).max(400)).max(10).default([]),
  generatedAt:z.string().datetime().optional(),
}).strict();
const attributes = z.object({
  name: name.optional(), category: z.enum(GARMENT_CATEGORY_IDS).optional(), subcategory: z.string().max(100).nullable().optional(),
  colors: colors.optional(),
  productColorName:z.string().trim().min(1).max(120).nullable().optional(),
  productColorCode:z.string().trim().min(1).max(80).nullable().optional(), seasons: textArray.optional(), styles: textArray.optional(), temperatureRange: temp.nullable().optional(),
  material: z.string().max(300).nullable().optional(), price: z.number().finite().nonnegative().max(100000000).nullable().optional(),
  productUrl: publicProductUrl.nullable().optional(),
  notes: note.nullable().optional(),
}).strict();
const garmentPatch = attributes.extend({
  locationId: z.string().min(1).max(200).optional(),
  status: z.enum(GARMENT_STATUS_VALUES).optional(),
  formality: z.number().int().min(1).max(5).nullable().optional(),
  warmth: z.number().int().min(1).max(5).nullable().optional(),
  fitNotes: z.string().max(1000).nullable().optional(),
  aiStyleAdvice: styleAdviceSchema.nullable().optional(),
  measurements:GarmentMeasurementsSchema.nullable().optional(),
  wearProfile:GarmentWearProfilePatchSchema.nullable().optional(),
  needsReview:z.boolean().optional(),
  reviewIssues:GarmentReviewIssuesSchema.optional(),
}).strict();
const base = { expectedRevision: revision, clientMutationId };
const entityArgs = z.object({ id, ...base }).strict();
const planArgs = z.object({ planId: id, ...base }).strict();
const imageArgs = z.object({ garmentId: id, assetId: id, ...base }).strict();
const items = z.array(id).min(1).max(50).refine(v => new Set(v).size === v.length);
const uniqueGarments=z.array(id).max(100).refine(v=>new Set(v).size===v.length);
const assessmentSchema=z.object({
  score:z.number().finite().min(0).max(100).optional(),
  verdict:z.enum(["worth_buying","consider","not_recommended","unknown"]),
  summary:z.string().trim().min(1).max(1000),
  matchReasons:z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  conflictReasons:z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  similarOwnedItemIds:uniqueGarments.default([]),
  suggestedOutfits:z.array(z.object({title:name,itemIds:items,reason:z.string().trim().min(1).max(600),layoutMembers:OutfitLayoutMembersSchema.optional()}).strict()).max(10).default([]),
}).strict();
const packingItemId=z.string().trim().min(1).max(200);
const packingItem=z.object({
  id:packingItemId.optional(),garmentId:id.nullable().optional(),
  label:z.string().trim().min(1).max(200).optional(),
  dateKeys:z.array(date).max(60).refine(v=>new Set(v).size===v.length).optional(),
  category:z.string().trim().max(100).nullable().optional(),
  checked:z.boolean().optional(),
}).strict();
const planNotes = z.string().trim().max(600);
const recommendationChoice=z.object({title:name,scene:z.string().trim().max(200).optional(),itemIds:items,outfitId:id.optional(),layoutMembers:OutfitLayoutMembersSchema.optional(),notes:planNotes.optional()}).strict();
const expectedPlan=z.object({planId:id,expectedRevision:revision}).strict();
export const UI_WRITE_ARGS = {
  updateGarment:entityArgs.extend({patch:garmentPatch}),
  updateWishlistItem:entityArgs.extend({patch:attributes.extend({assessment:assessmentSchema.optional(),image:agentImageInput.nullable().optional()}).strict()}),
  updateOutfit:entityArgs.extend({patch:z.object({name:name.optional(),scene:z.string().trim().max(200).optional(),itemIds:items.optional(),layoutMembers:OutfitLayoutMembersSchema.nullable().optional(),favorite:z.boolean().optional(),coverImage:agentImageInput.nullable().optional()}).strict()}),
  deleteGarment:entityArgs,deleteWishlistItem:entityArgs,deleteOutfit:entityArgs,
  setPrimaryImage:imageArgs,deleteGarmentImage:imageArgs,
  updateImageProvenance:z.object({resource:z.enum(["garments","outfits","wishlist"]),entityId:id,assetId:id,...base,provenance:ImageProvenanceSchema.nullable()}).strict(),
  appendGarmentImage:z.object({garmentId:id,...base,makePrimary:z.boolean().default(false),image:agentImageInput}).strict(),
  createOutfit:z.object({name,scene:z.string().trim().max(200).optional(),source:z.enum(["ai_generated","real_photo"]),itemIds:items,layoutMembers:OutfitLayoutMembersSchema.optional(),coverImage:agentImageInput.optional(),clientMutationId}).strict(),
  createWishlistItem:attributes.extend({name,category:z.enum(GARMENT_CATEGORY_IDS),colors,productUrl:publicProductUrl.optional(),assessment:assessmentSchema.optional(),image:agentImageInput.optional(),clientMutationId}),
  upsertPackingList:z.object({
    tripSlug:id.optional(),expectedRevision:revision.optional(),clientMutationId,
    title:name.optional(),startDate:date.optional(),endDate:date.optional(),locationSummary:z.string().trim().max(500).optional(),
    weatherLocation:WeatherLocationRefSchema.nullable().optional(),
    items:z.array(packingItem).max(300).default([]),
    removeItemIds:z.array(packingItemId).max(300).refine(v=>new Set(v).size===v.length).default([]),
  }).strict(),
  deletePackingList:z.object({tripSlug:id,...base}).strict(),
  setDailyRecommendations:z.object({
    date,primary:recommendationChoice,backups:z.array(recommendationChoice).min(2).max(2),
    expectedPlans:z.array(expectedPlan).max(100).refine(v=>new Set(v.map(x=>x.planId)).size===v.length),
    replaceExisting:z.boolean().default(false),clientMutationId,
  }).strict(),
  adoptRecommendation:z.object({date,planId:id.optional(),title:name,scene:z.string().max(200).optional(),itemIds:items,outfitId:id.optional(),layoutMembers:OutfitLayoutMembersSchema.optional(),notes:planNotes.optional(),clientMutationId}).strict(),
  markWorn:z.object({date,planId:id.optional(),garmentIds:items.optional(),outfitId:id.optional(),expectedRevision:revision.optional(),clientMutationId}).strict(),
  cancelWorn:planArgs.extend({date}),swapBackup:z.object({date,backupPlanId:id,expectedRevision:revision.optional(),clientMutationId}).strict(),
  removePlan:planArgs,togglePackingItem:z.object({tripSlug:id,itemId:z.string().min(1).max(200),checked:z.boolean(),...base}).strict(),
  setWishlistStatus:entityArgs.extend({status:z.enum(["interested","rejected","archived","purchased"])}),
  updateWardrobeProfile:z.object({expectedRevision:z.number().int().min(0),clientMutationId,patch:WardrobePreferenceProfilePatchSchema}).strict(),
  recordGarmentObservation:z.object({garmentId:id,...base,observation:GarmentObservationInputSchema}).strict(),
  updateGarmentObservation:z.object({
    garmentId:id,observationId:id,...base,
    resolved:z.boolean().optional(),
    resolvedNote:z.string().trim().max(200).nullable().optional(),
    remove:z.boolean().optional(),
    note:z.string().trim().min(1).max(500).optional(),
    topic:ObservationTopicSchema.nullable().optional(),
    sentiment:ObservationSentimentSchema.nullable().optional(),
  }).strict(),
} as const;
const invalid = (message: string): never => { throw new WorkspaceApiError(422, "invalid_request", message); };
const missing = (message: string): never => { throw new WorkspaceApiError(404, "not_found", message); };
const conflict = (message: string, current?: unknown): never => { throw new WorkspaceApiError(409, "conflict", message, false, current); };
const precondition = (message: string): never => { throw new WorkspaceApiError(409, "precondition_failed", message); };
function record(v: unknown): Dict { return v && typeof v === "object" && !Array.isArray(v) ? v as Dict : {}; }
function sameIds(a: string[], b: string[]) { return a.length === b.length && a.every(v => b.includes(v)); }
function committed(response: WorkspaceCommandResponse): WorkspaceCommandResponse {
  if (response.status !== "committed") throw new WorkspaceApiError(409, "mutation_in_progress", "同一操作处理中，请重试", true);
  return response;
}
async function row(ctx: Ctx, resource: WorkspaceResource, id: string) { return (await ctx.query.detail({ resource, id, userId: ctx.userId })).data; }
async function rev(ctx: Ctx) { return await ctx.query.serverRevision(ctx.userId); }
async function all(ctx: Ctx, resource: WorkspaceResource, day?: string) {
  let cursor: string | undefined; const result: WorkspaceEntity[] = [];
  do {
    const page = await ctx.query.list({ resource, userId: ctx.userId, limit: 200, cursor, ...(day ? { startDate: day, endDate: day } : {}) });
    result.push(...page.items); cursor = page.nextCursor;
  } while (cursor);
  return result;
}
async function readItem(ctx: Ctx, resource: WorkspaceResource, id: string) {
  const action = resource === "garments" ? "getGarment" : resource === "wishlist" ? "getWishlistItem" : resource === "outfits" ? "getOutfit" : resource === "trip-plans" ? "getPackingList" : undefined;
  if (!action) {
    const entity = await row(ctx, resource, id);
    const day = String(entity.payload.date ?? "");
    const result = await readUiAction("listPlans", { month: day.slice(0,7) }, ctx) as { items: { id: string }[] };
    const plan = result.items.find(p => p.id === id);
    if (!plan) return missing("计划不存在");
    return plan;
  }
  return await readUiAction(action, resource === "trip-plans" ? { tripSlug: id } : { id }, ctx);
}
async function check(ctx: Ctx, resource: WorkspaceResource, entity: WorkspaceEntity, expected?: number) {
  if (expected !== undefined && entity.revision !== expected) conflict("内容已在别处更新，请刷新", await readItem(ctx, resource, entity.id));
}
async function update(ctx: Ctx, resource: WorkspaceResource, entity: WorkspaceEntity, payload: Dict, mutations: WorkspaceAssetMutation[] = [], step = "update") {
  return committed(await ctx.command.update({ resource, entityId: entity.id, userId: ctx.userId, deviceId: ctx.deviceId,
    command: { expectedRevision: entity.revision, clientMutationId: ctx.stepId(step), payload, assetMutations: mutations } }));
}
async function del(ctx: Ctx, resource: WorkspaceResource, entity: WorkspaceEntity, step="delete") {
  committed(await ctx.command.delete({ resource, entityId: entity.id, userId: ctx.userId, deviceId: ctx.deviceId,
    command: { expectedRevision: entity.revision, clientMutationId: ctx.stepId(step) } }));
  return { deletedId: entity.id, syncVersion: await rev(ctx) };
}
async function location(ctx: Ctx, identifier?: string): Promise<string> {
  const locations = await all(ctx, "locations");
  const values = locations.map(e => ({ id: String(e.payload.dexieId ?? e.id), row: e }));
  if (identifier !== undefined) {
    const found = values.find(e => e.id === identifier);
    if (!found) return missing("收纳位置不存在");
    return found.id;
  }
  if (!values.length) return "home"; // existing internal compatibility default; never require a user-entered storage location
  values.sort((a,b) => Number(a.row.payload.sortOrder ?? 0)-Number(b.row.payload.sortOrder ?? 0));
  return values[0]!.id;
}
function assertLayoutMembersMatchItems(layoutMembers: OutfitLayoutMember[] | undefined, itemIds: readonly string[]) {
  if (!layoutMembers) return;
  const allowed = new Set(itemIds);
  const seenZoneOrder = new Set<string>();
  for (const m of layoutMembers) {
    if (!allowed.has(m.garmentId)) invalid("layoutMembers 中的 garmentId 必须包含在当前 itemIds 中");
    if (typeof m.layerOrder === "number") {
      const key = `${m.bodyZone ?? "upper"}:${m.layerOrder}`;
      if (seenZoneOrder.has(key)) invalid("同一身体区域内的 layerOrder 不能重复");
      seenZoneOrder.add(key);
    }
  }
}
function assertGarmentActiveForPlan(garment: WorkspaceEntity) {
  if (garment.payload.status === "repair" || garment.payload.status === "archived") {
    invalid("维修中或已归档的衣物不能加入新推荐计划");
  }
}
const WEAR_PROFILE_SECTIONS = ["layerSuitability", "sceneSuitability", "functionalFeatures", "styleAffinity"] as const;
function mergeWearProfile(existingRaw: unknown, patchRaw: unknown): Dict | null {
  if (patchRaw === null) return null;
  const existing = record(existingRaw);
  const patch = record(patchRaw);
  const merged: Dict = { ...existing };
  for (const key of WEAR_PROFILE_SECTIONS) {
    if (!Object.hasOwn(patch, key)) continue;
    const sectionPatch = patch[key];
    if (sectionPatch === null) {
      delete merged[key];
    } else if (sectionPatch && typeof sectionPatch === "object" && !Array.isArray(sectionPatch)) {
      const nextSection: Dict = { ...record(existing[key]) };
      for (const [sk, sv] of Object.entries(sectionPatch)) {
        if (sv === null) delete nextSection[sk];
        else if (sv !== undefined) nextSection[sk] = sv;
      }
      if (Object.keys(nextSection).length) merged[key] = nextSection;
      else delete merged[key];
    }
  }
  if (Object.hasOwn(patch, "source")) {
    if (patch.source === null) delete merged.source;
    else if (typeof patch.source === "string") merged.source = patch.source;
  }
  const hasContent = WEAR_PROFILE_SECTIONS.some((k) => merged[k] !== undefined) || merged.source !== undefined;
  if (!hasContent) return null;
  merged.updatedAt = typeof patch.updatedAt === "string" ? patch.updatedAt : new Date().toISOString();
  return merged;
}
function assertSafeFreeText(text: string | null | undefined) {
  if (typeof text !== "string") return;
  if (/data:/i.test(text)) invalid("备注文本中禁止包含 data: URI");
  if (/https?:\/\/[^\s]*(?:token|signature|password|credential|secret|api[_-]?key|authorization)=/i.test(text)) {
    invalid("备注文本中禁止包含敏感签名 URL");
  }
}
function readObservations(entity: WorkspaceEntity): Array<GarmentObservation & Dict> {
  if (!Array.isArray(entity.payload.observations)) return [];
  return entity.payload.observations.flatMap((entry) => {
    const parsed = GarmentObservationStoredSchema.safeParse(entry);
    return parsed.success ? [parsed.data as GarmentObservation & Dict] : [];
  });
}
function mergeAttributes(entity: WorkspaceEntity, patch: Dict): Dict {
  const payload = { ...entity.payload };
  for (const [k,v] of Object.entries(patch)) {
    // Keep the explicit null sentinel until the canonical command validator;
    // otherwise its legacy omitted-field preservation would undo a clear.
    if (v === null && k !== "measurements" && k !== "wearProfile") delete payload[k]; else payload[k] = v;
  }
  if (patch.category !== undefined || patch.subcategory !== undefined) {
    if (typeof payload.subcategory === "string" && !normalizeSubcategoryForCategory(payload.category as typeof GARMENT_CATEGORY_IDS[number],payload.subcategory)) {
      if (patch.subcategory === undefined) delete payload.subcategory;
      else invalid("二级分类不属于当前分类");
    }
  }
  if (Array.isArray(patch.seasons) && normalizeSeasonList(patch.seasons).length !== new Set(patch.seasons).size) invalid("季节无效");
  if (Array.isArray(patch.styles) && normalizeStyleList(patch.styles).length !== new Set(patch.styles).size) invalid("风格无效");
  return payload;
}
function recordImageProvenance(payload:Dict,assetId:string,provenance:unknown) {
  if(provenance!==undefined)payload.imageProvenanceByAssetId={...record(payload.imageProvenanceByAssetId),[assetId]:provenance};
}
function imageMutationPlan(entity: WorkspaceEntity, assetId: string, remove: boolean) {
  const allowed = new Set(visibleFields("garments", entity));
  const metaField = (row: Dict) => imageMetadataField(entity, row, "referenceOutfitImage");
  const refs = Object.entries(entity.assetRefs ?? {}).filter(([field]) => allowed.has(field)); const target = refs.find(([,ref]) => ref.assetId === assetId);
  if (!target) return missing("图片不存在");
  const payload = { ...entity.payload };
  const metas = Array.isArray(payload.referenceOutfitImages) ? payload.referenceOutfitImages.map(m => ({ ...record(m) })) : [];
  const mutations: WorkspaceAssetMutation[] = [];
  const main = refs.find(([field]) => field === "imageDataUrl");
  // Reuse before replacing or clearing the old binding; domain storage manages orphan lifetimes.
  const promote = (next: typeof target, swap: boolean) => {
    if (next[0] === "imageDataUrl") return;
    const meta = metas.find(m => metaField(m) === next[0]);
    if (swap && main) {
      mutations.push({ kind: "reuse", fieldName: next[0], assetId: main[1].assetId });
      if (meta) { if (payload.cropBox !== undefined) meta.cropBox = payload.cropBox; else delete meta.cropBox; }
    } else {
      mutations.push({ kind: "remove", fieldName: next[0] });
    }
    // Capture selected crop before altering metadata (below snapshot taken from original).
    const original = Array.isArray(entity.payload.referenceOutfitImages) ? entity.payload.referenceOutfitImages.map(m => ({ ...record(m) })).find(m => metaField(m) === next[0]) : undefined;
    if (original?.cropBox !== undefined) payload.cropBox = original.cropBox; else delete payload.cropBox;
    mutations.unshift({ kind: "reuse", fieldName: "imageDataUrl", assetId: next[1].assetId });
  };
  if (!remove) {
    if (target[0] === "imageDataUrl") return { payload, mutations };
    promote(target, true);
    payload.referenceOutfitImages = main ? metas : metas.filter(m => metaField(m) !== target[0]);
  } else {
    const removedFields = new Set(refs.filter(([,r]) => r.assetId === assetId).map(([field]) => field));
    if(payload.imageProvenanceByAssetId!==undefined){
      const saved={...record(payload.imageProvenanceByAssetId)};delete saved[assetId];payload.imageProvenanceByAssetId=saved;
    }
    const successor = removedFields.has("imageDataUrl") ? refs.find(([field]) => !removedFields.has(field)) : undefined;
    if (successor) promote(successor, false);
    else if (removedFields.has("imageDataUrl")) delete payload.cropBox;
    for (const field of removedFields) if (field !== "imageDataUrl" || !successor) mutations.push({ kind: "remove", fieldName: field });
    payload.referenceOutfitImages = metas.filter(m => !removedFields.has(metaField(m) ?? "") && metaField(m) !== successor?.[0]);
  }
  return { payload, mutations };
}

async function today(ctx: Ctx, date: string) {
  return await readUiAction("getToday", { date }, ctx) as { primary: {id:string}|null; backups: {id:string}[]; worn: {id:string}|null };
}
async function primary(ctx: Ctx, plan: WorkspaceEntity, step="primary") {
  committed(await ctx.command.setOutfitPlanPrimary({ entityId: plan.id, userId: ctx.userId, deviceId: ctx.deviceId,
    command: { expectedRevision:plan.revision, clientMutationId:ctx.stepId(step), payload:{} } }));
}
function planStatus(e: WorkspaceEntity) { return e.payload.worn === true ? "worn" : e.payload.status ?? "planned"; }
function dateMatches(e: WorkspaceEntity, date: string) { if (e.payload.date !== date) invalid("计划日期与请求不一致"); }
async function makePlan(ctx: Ctx, args: { date: string; title: string; scene?: string; itemIds?: string[]; outfitId?: string; layoutMembers?: OutfitLayoutMember[]; notes?: string },step="create",recommendationSet=false) {
  let inheritedLayout: OutfitLayoutMember[] | undefined;
  // An explicitly referenced saved outfit must own exactly the selected garments. Edited drafts are manual_items.
  if (args.outfitId) {
    const outfit = await readItem(ctx, "outfits", args.outfitId) as { itemIds: string[]; layoutMembers?: OutfitLayoutMember[] };
    if (args.itemIds && !sameIds(args.itemIds, outfit.itemIds)) invalid("套装与衣物选择不一致");
    inheritedLayout = outfit.layoutMembers;
    if (args.layoutMembers) assertLayoutMembersMatchItems(args.layoutMembers, outfit.itemIds);
  }
  if (args.itemIds && args.layoutMembers) assertLayoutMembersMatchItems(args.layoutMembers, args.itemIds);
  if (args.notes !== undefined) assertSafeFreeText(args.notes);
  for (const garmentId of args.itemIds ?? []) await row(ctx, "garments", garmentId);
  if (!args.outfitId && !args.itemIds?.length) invalid("计划至少需要一件衣物");
  const layoutMembers = args.layoutMembers ?? inheritedLayout;
  const p: Dict = {
    date:args.date, title:args.title, ...(args.scene ? { scene:args.scene } : {}),
    ...(args.notes ? { notes:args.notes } : {}),
    ...(layoutMembers?.length ? { layoutMembers } : {}),
    status:"planned", isPrimary:false,...(recommendationSet?{aiRecommendationSet:true}:{}),
    ...(args.outfitId ? { sourceType:"saved_outfit", outfitId:args.outfitId } : { sourceType:"manual_items", garmentIds:args.itemIds })
  };
  const response = committed(await ctx.command.create({ resource:"outfit-plans", userId:ctx.userId, deviceId:ctx.deviceId,
    command:{clientMutationId:ctx.stepId(step), payload:p, assetMutations:[]} }));
  if (!response.entity) throw new WorkspaceApiError(500,"server","计划写入未返回数据");
  return response.entity;
}
async function mark(ctx: Ctx, plan: WorkspaceEntity, date: string) {
  const outfitId = typeof plan.payload.outfitId === "string" ? plan.payload.outfitId : undefined;
  if (outfitId) {
    // The canonical outfit command marks by outfit/date rather than plan ID. Reject ambiguity instead of touching another plan.
    const matches = (await all(ctx,"outfit-plans",date)).filter(p => p.payload.outfitId === outfitId && ["planned","worn","changed"].includes(String(planStatus(p))));
    if (matches.length !== 1 || matches[0]?.id !== plan.id) return conflict("当天存在重复套装计划，请先处理重复项");
    const outfit = await row(ctx,"outfits",outfitId);
    const legacyIds = outfit.payload.legacyItemIds ?? outfit.payload.itemIds;
    const canonicalIds = Array.isArray(outfit.payload.garmentIds)? outfit.payload.garmentIds : undefined;
    const rawGarments = await all(ctx,"garments");
    const actual = rawGarments.filter(g => canonicalIds ? canonicalIds.includes(g.id) : Array.isArray(legacyIds) && legacyIds.includes(g.payload.legacyItemId)).map(g => g.id);
    const projected = await readItem(ctx,"outfits",outfitId) as { itemIds:string[] };
    if (!actual.length || !sameIds(actual,projected.itemIds)) conflict("此套装的旧衣物关联尚未迁移，请先在原衣橱保存一次");
    committed(await ctx.command.markWorn({resource:"outfits",entityId:outfitId,userId:ctx.userId,deviceId:ctx.deviceId,
      command:{expectedRevision:outfit.revision,clientMutationId:ctx.stepId("wear"),wornAt:`${date}T12:00:00.000Z`}}));
  } else {
    committed(await ctx.command.markWorn({resource:"outfit-plans",entityId:plan.id,userId:ctx.userId,deviceId:ctx.deviceId,
      command:{expectedRevision:plan.revision,clientMutationId:ctx.stepId("wear"),wornAt:`${date}T12:00:00.000Z`}}));
  }
}
async function verifiedAssessment(ctx:Ctx,a:z.infer<typeof assessmentSchema>) {
  for(const itemId of new Set([...a.similarOwnedItemIds,...a.suggestedOutfits.flatMap(o=>o.itemIds)]))await row(ctx,"garments",itemId);
  for(const outfit of a.suggestedOutfits) assertLayoutMembersMatchItems(outfit.layoutMembers, outfit.itemIds);
  return {...a,generatedAt:new Date().toISOString()};
}

function validateNewCatalog(payload:Dict) {
  if(typeof payload.subcategory==="string"&&!normalizeSubcategoryForCategory(payload.category as typeof GARMENT_CATEGORY_IDS[number],payload.subcategory))invalid("二级分类不属于当前分类");
  if(Array.isArray(payload.seasons)&&normalizeSeasonList(payload.seasons).length!==new Set(payload.seasons).size)invalid("季节无效");
  if(Array.isArray(payload.styles)&&normalizeStyleList(payload.styles).length!==new Set(payload.styles).size)invalid("风格无效");
}

async function editPackingItems(ctx:Ctx,a:z.infer<typeof UI_WRITE_ARGS.upsertPackingList>,entity:WorkspaceEntity|undefined,start:string,end:string) {
  const existing=Array.isArray(entity?.payload.packingChecklist)?entity.payload.packingChecklist:
    Array.isArray(entity?.payload.packingChecklistItems)?entity.payload.packingChecklistItems:[];
  const rows=existing.map(record);
  const oldIds=rows.map(r=>String(r.id));
  if(new Set(oldIds).size!==oldIds.length)invalid("旧清单项编号不唯一，请先核对");
  for(const remove of a.removeItemIds)if(!oldIds.includes(remove))missing("待移除清单项不存在");
  const submitted=a.items.flatMap(item=>item.id?[item.id]:[]);
  if(new Set(submitted).size!==submitted.length||submitted.some(id=>a.removeItemIds.includes(id)))invalid("清单项重复或同时要求移除");
  const list=rows.filter(r=>!a.removeItemIds.includes(String(r.id)));
  for(const [index,item]of a.items.entries()) {
    const found=item.id===undefined?-1:list.findIndex(r=>r.id===item.id);
    if(item.id!==undefined&&found<0&&entity)missing("编辑的清单项不存在；新增项请省略 id");
    const old=found>=0?list[found]:{};
    const garment=item.garmentId? await row(ctx,"garments",item.garmentId):undefined;
    if(item.dateKeys?.some(d=>d<start||d>end))invalid("清单日期不在旅行起止范围");
    const label=item.label??(typeof old.label==="string"?old.label:undefined)??(typeof garment?.payload.name==="string"?garment.payload.name:undefined);
    if(!label)invalid("清单项须填写真实衣物或名称");
    const newItem:Dict={...old,id:item.id??ctx.stepId("packing-item-"+index),label,checked:item.checked??(old.checked===true),
      ...(item.dateKeys===undefined?{}:{dateKeys:item.dateKeys}),updatedAt:new Date().toISOString()};
    if(item.dateKeys!==undefined)delete newItem.day;
    if(item.garmentId!==undefined){
      delete newItem.itemId;delete newItem.garmentId;
      if(item.garmentId){newItem.garmentId=item.garmentId;newItem.source="wardrobe";}
      else newItem.source="manual";
    }else if(!old.source)newItem.source=old.garmentId||old.itemId?"wardrobe":"manual";
    if(item.category!==undefined){if(item.category===null)delete newItem.category;else newItem.category=item.category;}
    else if(!old.category&&typeof garment?.payload.category==="string")newItem.category=garment.payload.category;
    if(found>=0)list[found]=newItem;else list.push(newItem);
  }
  if(list.length>300)invalid("清单数量超过上限");
  return list;
}

export async function writeUiAction(action: string, args: Dict, ctx: Ctx): Promise<unknown> {
  switch (action) {
    case "updateGarment":
    case "updateWishlistItem": {
      const resource = action === "updateGarment" ? "garments" : "wishlist";
      const a = UI_WRITE_ARGS[action].parse(args);
      const entity = await row(ctx, resource, a.id);
      await check(ctx, resource, entity, a.expectedRevision);
      if (!Object.keys(a.patch).length) invalid("没有需要更新的字段");
      const patch: Dict = { ...a.patch };
      if (resource === "garments" && typeof patch.locationId === "string") patch.locationId = await location(ctx, patch.locationId);
      if (resource === "garments" && patch.aiStyleAdvice && typeof patch.aiStyleAdvice === "object" && !Array.isArray(patch.aiStyleAdvice)) {
        const advice = record(patch.aiStyleAdvice);
        patch.aiStyleAdvice = { ...advice, generatedAt: typeof advice.generatedAt === "string" ? advice.generatedAt : new Date().toISOString() };
      }
      if (resource === "garments" && patch.wearProfile !== undefined) {
        patch.wearProfile = mergeWearProfile(entity.payload.wearProfile, patch.wearProfile);
      }
      if(resource==="wishlist"&&patch.assessment!==undefined) {
        patch.aiAssessment=await verifiedAssessment(ctx,assessmentSchema.parse(patch.assessment));
        delete patch.assessment;
      }
      const hasWishlistImagePatch = resource === "wishlist" && patch.image !== undefined;
      const wishlistImagePatch = hasWishlistImagePatch ? patch.image as z.infer<typeof agentImageInput> | null : undefined;
      if (hasWishlistImagePatch) {
        if (!ctx.scopes.includes("images:read")) throw new WorkspaceApiError(403, "auth", "没有图片访问权限");
        delete patch.image;
      }
      const payload = mergeAttributes(entity,resource==="garments"?applyGarmentReviewPatch(entity.payload,patch):patch);
      const mutations: WorkspaceAssetMutation[] = [];
      let commandId: string | undefined;
      if (hasWishlistImagePatch) {
        const oldImage = entity.assetRefs?.imageDataUrl;
        if (wishlistImagePatch === null) {
          if (oldImage) {
            mutations.push({ kind: "remove", fieldName: "imageDataUrl" });
            if (payload.imageProvenanceByAssetId !== undefined) {
              const saved = { ...record(payload.imageProvenanceByAssetId) };
              delete saved[oldImage.assetId];
              payload.imageProvenanceByAssetId = saved;
            }
          }
          delete payload.primaryImageAssetId;
        } else {
          const stage = ctx.stagedImage;
          if (!stage) throw new WorkspaceApiError(500, "server", "种草图片上传准备失败");
          commandId = stage.commandId;
          if (wishlistImagePatch?.provenance?.kind === "ai_generated_outfit") {
            invalid("种草商品图不能标作AI套装");
          }
          if (oldImage && payload.imageProvenanceByAssetId !== undefined) {
            const saved = { ...record(payload.imageProvenanceByAssetId) };
            delete saved[oldImage.assetId];
            payload.imageProvenanceByAssetId = saved;
          }
          mutations.push(stage.mutation);
          recordImageProvenance(payload, stage.assetId, wishlistImagePatch?.provenance);
          delete payload.primaryImageAssetId;
        }
      }
      if (commandId) {
        committed(await ctx.command.update({
          resource,
          entityId: entity.id,
          userId: ctx.userId,
          deviceId: ctx.deviceId,
          command: { expectedRevision: entity.revision, clientMutationId: commandId, payload, assetMutations: mutations },
        }));
      } else {
        await update(ctx, resource, entity, payload, mutations);
      }
      return { item: await readItem(ctx, resource, entity.id), syncVersion: await rev(ctx) };
    }
    case "updateOutfit": {
      const a = UI_WRITE_ARGS.updateOutfit.parse(args);
      const entity = await row(ctx, "outfits", a.id);
      await check(ctx, "outfits", entity, a.expectedRevision);
      if (!Object.keys(a.patch).length) invalid("没有需要更新的字段");
      if (a.patch.coverImage !== undefined && !ctx.scopes.includes("images:read")) {
        throw new WorkspaceApiError(403, "auth", "没有图片访问权限");
      }
      const payload: Dict = { ...entity.payload };
      if (a.patch.name !== undefined) payload.name = a.patch.name;
      if (a.patch.scene !== undefined) { payload.scene = a.patch.scene; payload.activity = a.patch.scene; }
      if (a.patch.favorite !== undefined) payload.favorite = a.patch.favorite;
      if (a.patch.itemIds !== undefined || a.patch.layoutMembers !== undefined) {
        const allGarments = await all(ctx, "garments");
        const previousItemIds = resolveUiGarmentIds(entity.payload.garmentIds ?? entity.payload.legacyItemIds ?? entity.payload.itemIds, allGarments);
        const previousLayout = OutfitLayoutMembersSchema.safeParse(entity.payload.layoutMembers);
        const prevLayoutArr = previousLayout.success ? previousLayout.data.filter(m => previousItemIds.includes(m.garmentId)) : undefined;
        if (a.patch.itemIds !== undefined) {
          for (const gid of a.patch.itemIds) await row(ctx, "garments", gid);
        }
        const effectiveItemIds = a.patch.itemIds ?? previousItemIds;
        if (a.patch.layoutMembers && a.patch.layoutMembers !== null) {
          assertLayoutMembersMatchItems(a.patch.layoutMembers, effectiveItemIds);
        }
        const wornPlans = (await all(ctx, "outfit-plans")).filter(p => {
          if ((p.payload.outfitId !== entity.id && p.payload.actualOutfitId !== entity.id) || planStatus(p) !== "worn") return false;
          const needGarmentSnap = a.patch.itemIds !== undefined && !Array.isArray(p.payload.actualGarmentIds);
          const needLayoutSnap = !Array.isArray(p.payload.actualLayoutMembers);
          return needGarmentSnap || needLayoutSnap;
        });
        for (const [idx, plan] of wornPlans.entries()) {
          const snap: Dict = { ...plan.payload };
          if (!Array.isArray(snap.actualGarmentIds) && a.patch.itemIds !== undefined) snap.actualGarmentIds = previousItemIds;
          if (!Array.isArray(snap.actualLayoutMembers)) snap.actualLayoutMembers = prevLayoutArr ?? [];
          await update(ctx, "outfit-plans", plan, snap, [], "snapshot-worn-" + idx);
        }
        if (a.patch.itemIds !== undefined) {
          payload.garmentIds = a.patch.itemIds;
          delete payload.legacyItemIds;
          delete payload.itemIds;
        }
        if (a.patch.layoutMembers === null) {
          delete payload.layoutMembers;
        } else if (a.patch.layoutMembers !== undefined) {
          if (a.patch.layoutMembers.length) payload.layoutMembers = a.patch.layoutMembers;
          else delete payload.layoutMembers;
        } else if (a.patch.itemIds !== undefined && Array.isArray(payload.layoutMembers)) {
          const keep = new Set(a.patch.itemIds);
          const filtered = OutfitLayoutMembersSchema.safeParse(payload.layoutMembers);
          if (filtered.success) {
            const kept = filtered.data.filter(m => keep.has(m.garmentId));
            if (kept.length) payload.layoutMembers = kept;
            else delete payload.layoutMembers;
          }
        }
      }
      const mutations: WorkspaceAssetMutation[] = [];
      let commandId: string | undefined;
      if (a.patch.coverImage !== undefined) {
        const allowed = new Set(visibleFields("outfits", entity));
        const refs = Object.entries(entity.assetRefs ?? {}).filter(([field]) => allowed.has(field));
        const oldCover = refs.find(([field]) => field === "coverImageDataUrl");
        if (a.patch.coverImage === null) {
          if (oldCover) {
            mutations.push({ kind: "remove", fieldName: "coverImageDataUrl" });
            const stillReferenced = refs.some(([field, ref]) => field !== "coverImageDataUrl" && ref.assetId === oldCover[1].assetId);
            if (!stillReferenced && payload.imageProvenanceByAssetId !== undefined) {
              const saved = { ...record(payload.imageProvenanceByAssetId) };
              delete saved[oldCover[1].assetId];
              payload.imageProvenanceByAssetId = saved;
            }
          }
          delete payload.primaryImageAssetId;
        } else {
          const stage = ctx.stagedImage;
          if (!stage) throw new WorkspaceApiError(500, "server", "套装图片上传准备失败");
          commandId = stage.commandId;
          const provenance = a.patch.coverImage.provenance;
          const isAi = entity.payload.source === "ai" || entity.payload.source === "ai_generated";
          if (provenance && (isAi ? provenance.kind !== "ai_generated_outfit" : provenance.kind !== "owner_photo")) {
            invalid("套装封面来源与套装类型不一致");
          }
          if (oldCover && !refs.some(([field, ref]) => field !== "coverImageDataUrl" && ref.assetId === oldCover[1].assetId)) {
            const oldRef = "outfitRealImage:" + ctx.stepId("preserve-old-cover");
            mutations.push({ kind: "reuse", fieldName: oldRef, assetId: oldCover[1].assetId });
            const metas = Array.isArray(payload.outfitRealImages) ? payload.outfitRealImages.map(m => ({ ...record(m) })) : [];
            const now = new Date().toISOString();
            metas.push({ id: oldRef.slice("outfitRealImage:".length), assetField: oldRef, createdAt: now, updatedAt: now });
            payload.outfitRealImages = metas;
          }
          mutations.push(stage.mutation);
          recordImageProvenance(payload, stage.assetId, provenance);
          delete payload.primaryImageAssetId;
        }
      }
      committed(await ctx.command.update({
        resource: "outfits",
        entityId: entity.id,
        userId: ctx.userId,
        deviceId: ctx.deviceId,
        command: { expectedRevision: entity.revision, clientMutationId: commandId ?? ctx.stepId("update-outfit"), payload, assetMutations: mutations },
      }));
      return { item: await readItem(ctx, "outfits", entity.id), syncVersion: await rev(ctx) };
    }
    case "updateImageProvenance": {
      if (!ctx.scopes.includes("images:read")) throw new WorkspaceApiError(403, "auth", "授权不包含图片访问");
      const a = UI_WRITE_ARGS.updateImageProvenance.parse(args);
      const entity = await row(ctx, a.resource, a.entityId);
      await check(ctx, a.resource, entity, a.expectedRevision);
      if (!visibleUiAsset(a.resource, entity, a.assetId)) return missing("图片不存在或未绑定到当前记录");
      if (a.provenance) {
        if ((a.resource === "garments" || a.resource === "wishlist") && a.provenance.kind === "ai_generated_outfit") {
          invalid("单品或种草图片不能标作AI套装");
        }
        if (a.resource === "outfits" && !(entity.payload.source === "ai" || entity.payload.source === "ai_generated") && a.provenance.kind === "ai_generated_outfit") {
          invalid("实拍套装图片不能标作AI套装");
        }
      }
      const saved = { ...record(entity.payload.imageProvenanceByAssetId) };
      if (a.provenance === null) delete saved[a.assetId];
      else saved[a.assetId] = a.provenance;
      const payload = { ...entity.payload, imageProvenanceByAssetId: saved };
      await update(ctx, a.resource, entity, payload, [], "update-provenance");
      return { item: await readItem(ctx, a.resource, entity.id), syncVersion: await rev(ctx) };
    }
    case "deleteGarment":
    case "deleteWishlistItem":
    case "deleteOutfit": {
      const a = entityArgs.parse(args);
      const resource = action === "deleteGarment" ? "garments" : action === "deleteWishlistItem" ? "wishlist" : "outfits";
      const entity = await row(ctx, resource, a.id);
      await check(ctx, resource, entity, a.expectedRevision);
      return del(ctx, resource, entity);
    }
    case "createWishlistItem": {
      const a=UI_WRITE_ARGS.createWishlistItem.parse(args),stage=ctx.stagedImage;
      if(a.image&&!stage)throw new WorkspaceApiError(500,"server","种草图片上传准备失败");
      const {image:_image,assessment,clientMutationId:_id,...attrs}=a;
      validateNewCatalog(attrs);
      const payload:Dict={...attrs,status:"interested",purchased:false};
      if(stage){
        if(a.image?.provenance?.kind==="ai_generated_outfit")invalid("种草商品图不能标作AI套装");
        recordImageProvenance(payload,stage.assetId,a.image?.provenance);
      }
      if(assessment)payload.aiAssessment=await verifiedAssessment(ctx,assessment);
      const response=committed(await ctx.command.create({resource:"wishlist",userId:ctx.userId,deviceId:ctx.deviceId,
        command:{clientMutationId:stage?.commandId??ctx.stepId("create-wishlist"),payload,assetMutations:stage?[stage.mutation]:[]}}));
      if(!response.entity)throw new WorkspaceApiError(500,"server","种草写入未返回数据");
      return {item:await readItem(ctx,"wishlist",response.entity.id),syncVersion:await rev(ctx)};
    }
    case "upsertPackingList": {
      const a=UI_WRITE_ARGS.upsertPackingList.parse(args);
      const entity=a.tripSlug?await row(ctx,"trip-plans",a.tripSlug):undefined;
      if(entity&&a.expectedRevision===undefined)invalid("编辑清单必须提供当前版本");
      if(!entity&&a.expectedRevision!==undefined)invalid("创建清单不应提供版本");
      if(entity)await check(ctx,"trip-plans",entity,a.expectedRevision);
      const current=entity?.payload??{};
      const start=a.startDate??String(current.startDate??"");
      const end=a.endDate??String(current.endDate??"");
      const title=a.title??String(current.title??"").trim();
      if(!date.safeParse(start).success||!date.safeParse(end).success||start>end||!title)invalid("旅行起止日期和标题不完整");
      const list=await editPackingItems(ctx,a,entity,start,end);
      const payload:Dict={...current,title,startDate:start,endDate:end,type:current.type??"travel",packingEnabled:true,packingChecklist:list,
        ...(Array.isArray(current.packingChecklistItems)?{packingChecklistItems:list}:{}),
        ...(a.locationSummary===undefined?{}:{locationSummary:a.locationSummary})};
      if(a.weatherLocation===null)delete payload.weatherLocation;
      else if(a.weatherLocation!==undefined)payload.weatherLocation=a.weatherLocation;
      let tripId=entity?.id;
      if(entity)await update(ctx,"trip-plans",entity,payload);
      else {
        const response=committed(await ctx.command.create({resource:"trip-plans",userId:ctx.userId,deviceId:ctx.deviceId,
          command:{clientMutationId:ctx.stepId("create-packing"),payload,assetMutations:[]}}));
        if(!response.entity)throw new WorkspaceApiError(500,"server","清单写入未返回数据");
        tripId=response.entity.id;
      }
      return {list:await readItem(ctx,"trip-plans",tripId!),syncVersion:await rev(ctx)};
    }
    case "deletePackingList": {
      const a=UI_WRITE_ARGS.deletePackingList.parse(args);
      const entity=await row(ctx,"trip-plans",a.tripSlug);
      if(!hasPackingList(entity))return missing("打包清单不存在");
      await check(ctx,"trip-plans",entity,a.expectedRevision);
      const payload:Dict={...entity.payload,packingEnabled:false};
      delete payload.packingChecklist;
      delete payload.packingChecklistItems;
      const updated=await update(ctx,"trip-plans",entity,payload,[],"disable-packing");
      return {deletedTripSlug:entity.id,revision:updated.revision??entity.revision+1,syncVersion:await rev(ctx)};
    }
    case "setDailyRecommendations": {
      const a=UI_WRITE_ARGS.setDailyRecommendations.parse(args);
      const allPlans=await all(ctx,"outfit-plans",a.date);
      if(allPlans.some(p=>["worn","changed"].includes(String(planStatus(p)))))conflict("当天已有实际穿着或已记录变更，不替换");
      const planned=allPlans.filter(p=>planStatus(p)==="planned");
      if(planned.length!==a.expectedPlans.length||planned.some(p=>!a.expectedPlans.some(e=>e.planId===p.id&&e.expectedRevision===p.revision)))
        conflict("当天穿搭计划已变化，请刷新后再决定");
      if(planned.length&&!a.replaceExisting)conflict("已有未确认穿着的计划，需明确同意替换");
      const choices=[a.primary,...a.backups];
      if(new Set(choices.map(c=>JSON.stringify([...c.itemIds].sort()))).size!==3)invalid("主计划及两套备选必须为不同搭配");
      // Validate ALL candidate links before replacing anything; further errors
      // during delete/create/promote still roll back the entire UI receipt.
      for(const choice of choices){
        for(const garmentId of choice.itemIds){
          const g = await row(ctx,"garments",garmentId);
          assertGarmentActiveForPlan(g);
        }
        if(choice.outfitId){
          const outfit=await readItem(ctx,"outfits",choice.outfitId) as {itemIds:string[]};
          if(!sameIds(outfit.itemIds,choice.itemIds))invalid("套装与衣物选择不一致");
        }
      }
      for(const [index,plan]of planned.entries())await del(ctx,"outfit-plans",plan,"replace-plan-"+index);
      const created:WorkspaceEntity[]=[];
      for(const [index,choice]of choices.entries())created.push(await makePlan(ctx,{...choice,date:a.date},"daily-"+index,true));
      await primary(ctx,created[0]!);
      const current=await today(ctx,a.date);
      if(current.primary?.id!==created[0]!.id||!sameIds(current.backups.map(p=>p.id),created.slice(1).map(p=>p.id)))
        throw new WorkspaceApiError(500,"server","未能读回主计划与两套备选");
      return {primary:current.primary,backups:current.backups,syncVersion:await rev(ctx)};
    }
    case "appendGarmentImage": {
      const a=UI_WRITE_ARGS.appendGarmentImage.parse(args), stage=ctx.stagedImage;
      if (!stage) throw new WorkspaceApiError(500,"server","图片上传准备失败");
      const entity=await row(ctx,"garments",a.garmentId);
      await check(ctx,"garments",entity,a.expectedRevision);
      const allowed=new Set(visibleFields("garments",entity));
      const refs=Object.entries(entity.assetRefs??{}).filter(([field])=>allowed.has(field));
      const visibleIds=new Set(refs.map(([,ref])=>ref.assetId));
      if(visibleIds.size>=50) invalid("单品图片数量已达上限");
      const payload={...entity.payload};
      if(a.image.provenance?.kind==="ai_generated_outfit")invalid("单品图不能标作AI套装");
      recordImageProvenance(payload,stage.assetId,a.image.provenance);
      const metas=Array.isArray(payload.referenceOutfitImages)?payload.referenceOutfitImages.map(m=>({...record(m)})):[];
      const mutations:WorkspaceAssetMutation[]=[];
      const field=stage.mutation.fieldName;
      const addMeta=(name:string,cropBox?:unknown)=>{
        const now=new Date().toISOString();
        metas.push({id:name.slice("referenceOutfitImage:".length),assetField:name,createdAt:now,updatedAt:now,...(cropBox===undefined?{}:{cropBox})});
      };
      if (a.makePrimary || !refs.length) {
        // Preserve the old main image as an independently bound reference
        // BEFORE replacing the main slot, including the existing crop metadata.
        const oldMain=refs.find(([name])=>name==="imageDataUrl");
        if(oldMain&&!refs.some(([name,ref])=>name!=="imageDataUrl"&&ref.assetId===oldMain[1].assetId)) {
          const oldRef="referenceOutfitImage:"+ctx.stepId("preserve-old-primary");
          mutations.push({kind:"reuse",fieldName:oldRef,assetId:oldMain[1].assetId});
          addMeta(oldRef,payload.cropBox);
        }
        // New uploaded canonical id is known; bind it first, then promote and
        // remove the temporary reference binding, all in one domain transaction.
        mutations.push(stage.mutation,{kind:"reuse",fieldName:"imageDataUrl",assetId:stage.assetId},{kind:"remove",fieldName:field});
        delete payload.cropBox;
        delete payload.primaryImageAssetId;
      } else {
        mutations.push(stage.mutation);
        addMeta(field);
      }
      payload.referenceOutfitImages=metas;
      committed(await ctx.command.update({resource:"garments",entityId:entity.id,userId:ctx.userId,deviceId:ctx.deviceId,
        command:{expectedRevision:entity.revision,clientMutationId:stage.commandId,payload,assetMutations:mutations}}));
      const item=await readItem(ctx,"garments",entity.id);
      return {item,syncVersion:await rev(ctx)};
    }
    case "createOutfit": {
      const a=UI_WRITE_ARGS.createOutfit.parse(args),stage=ctx.stagedImage;
      if(a.coverImage&&!stage)throw new WorkspaceApiError(500,"server","套装图片上传准备失败");
      // UUIDs must resolve to current garments of this exact owner. Do not
      // accept names/legacy numbers/foreign ids or introduce a second library.
      for(const garmentId of a.itemIds)await row(ctx,"garments",garmentId);
      assertLayoutMembersMatchItems(a.layoutMembers, a.itemIds);
      const payload:Dict={name:a.name,activity:a.scene??"",source:a.source,garmentIds:a.itemIds,...(a.layoutMembers?.length?{layoutMembers:a.layoutMembers}:{}),wornDates:[]};
      if(stage){
        const provenance=a.coverImage?.provenance;
        if(provenance&&(a.source==="ai_generated"?provenance.kind!=="ai_generated_outfit":provenance.kind!=="owner_photo"))
          invalid("套装封面来源与套装类型不一致");
        recordImageProvenance(payload,stage.assetId,provenance);
      }
      const response=committed(await ctx.command.create({resource:"outfits",userId:ctx.userId,deviceId:ctx.deviceId,
        command:{clientMutationId:stage?.commandId??ctx.stepId("create-outfit"),payload,assetMutations:stage?[stage.mutation]:[]}}));
      if(!response.entity)throw new WorkspaceApiError(500,"server","套装写入未返回数据");
      return {item:await readItem(ctx,"outfits",response.entity.id),syncVersion:await rev(ctx)};
    }
    case "setPrimaryImage":
    case "deleteGarmentImage": {
      if (!ctx.scopes.includes("images:read")) throw new WorkspaceApiError(403,"auth","授权不包含图片访问");
      const a = imageArgs.parse(args);
      const entity = await row(ctx, "garments", a.garmentId);
      await check(ctx, "garments", entity, a.expectedRevision);
      const {payload,mutations} = imageMutationPlan(entity,a.assetId,action === "deleteGarmentImage");
      delete payload.primaryImageAssetId;
      await update(ctx, "garments", entity, payload, mutations);
      return { item: await readItem(ctx, "garments", entity.id), syncVersion: await rev(ctx) };
    }
    case "adoptRecommendation": {
      const a = UI_WRITE_ARGS.adoptRecommendation.parse(args);
      if ((await today(ctx,a.date)).worn) precondition("当天已有实际穿着，请先取消确认");
      if (a.planId) {
        const source = await row(ctx,"outfit-plans",a.planId); dateMatches(source,a.date);
        if (planStatus(source) !== "planned") precondition("只能采用尚未穿着的计划");
      }
      // A draft creates a new plan, preserving the old primary as a backup, rather than silently overwriting it.
      for (const garmentId of a.itemIds) {
        const g = await row(ctx, "garments", garmentId);
        assertGarmentActiveForPlan(g);
      }
      const plan = await makePlan(ctx,a);
      await primary(ctx,plan);
      return { plan:await readItem(ctx,"outfit-plans",plan.id),syncVersion:await rev(ctx) };
    }
    case "markWorn": {
      const a = UI_WRITE_ARGS.markWorn.parse(args);
      let plan = a.planId ? await row(ctx,"outfit-plans",a.planId) : undefined;
      if (plan) {
        dateMatches(plan,a.date); await check(ctx,"outfit-plans",plan,a.expectedRevision);
        if (planStatus(plan) !== "planned") precondition("只能确认计划中的穿搭");
        const view = await readItem(ctx,"outfit-plans",plan.id) as {itemIds:string[]; outfitId?:string};
        if (a.outfitId && a.outfitId !== view.outfitId) invalid("套装与已有计划不一致");
        if (a.garmentIds && !sameIds(a.garmentIds,view.itemIds)) invalid("衣物与已有计划不一致");
      }
      if ((await today(ctx,a.date)).worn) precondition("当天已有实际穿着，请先取消确认");
      if (!plan) {
        if (a.expectedRevision !== undefined) invalid("没有指定计划，不能检查计划版本");
        plan = await makePlan(ctx,{date:a.date,title:"当日穿着",itemIds:a.garmentIds,outfitId:a.outfitId});
        await primary(ctx,plan);
        plan = await row(ctx,"outfit-plans",plan.id);
      }
      // Verify all garments are still owned and active before the canonical wear command.
      const item = await readItem(ctx,"outfit-plans",plan.id) as {itemIds:string[]};
      if (!item.itemIds.length) invalid("计划没有可确认的衣物");
      for (const garmentId of item.itemIds) await row(ctx,"garments",garmentId);
      await mark(ctx,plan,a.date);
      const result = await readItem(ctx,"outfit-plans",plan.id) as {status:string};
      if (result.status !== "worn") throw new WorkspaceApiError(500,"server","实际穿着未能读回确认");
      return { plan:result,syncVersion:await rev(ctx) };
    }
    case "cancelWorn": {
      const a = UI_WRITE_ARGS.cancelWorn.parse(args);
      const plan = await row(ctx,"outfit-plans",a.planId); dateMatches(plan,a.date);
      await check(ctx,"outfit-plans",plan,a.expectedRevision);
      if (planStatus(plan) !== "worn") precondition("只能取消已确认的穿搭");
      const view = await readItem(ctx,"outfit-plans",plan.id) as {itemIds:string[]};
      const outfitId = typeof plan.payload.actualOutfitId === "string" ? plan.payload.actualOutfitId : typeof plan.payload.outfitId === "string" ? plan.payload.outfitId : undefined;
      const events = await all(ctx,"wear-events",a.date);
      const overlapping = events.some(e => view.itemIds.includes(String(e.payload.garmentId)) &&
        (outfitId ? e.payload.sourceOutfitId !== outfitId : e.payload.sourcePlanId !== plan.id));
      if (overlapping) precondition("当天有其他关联穿着记录，请先在衣橱内处理，以免影响穿着历史");
      if (outfitId) {
        const same = (await all(ctx,"outfit-plans",a.date)).filter(p => planStatus(p) === "worn" && (p.payload.outfitId === outfitId || p.payload.actualOutfitId === outfitId));
        if (same.length !== 1 || !(plan.payload.plannedBeforeWorn || plan.payload.wearOrigin === "planned_confirmed")) precondition("该实际穿搭未关联可恢复的唯一计划，请在衣橱中取消");
        const outfit = await row(ctx,"outfits",outfitId);
        committed(await ctx.command.cancelWorn({resource:"outfits",entityId:outfitId,userId:ctx.userId,deviceId:ctx.deviceId,command:{expectedRevision:outfit.revision,clientMutationId:ctx.stepId("cancel"),date:a.date,payload:{}}}));
      } else {
        committed(await ctx.command.cancelWorn({resource:"outfit-plans",entityId:plan.id,userId:ctx.userId,deviceId:ctx.deviceId,command:{expectedRevision:plan.revision,clientMutationId:ctx.stepId("cancel"),date:a.date,payload:{}}}));
      }
      const result = await readItem(ctx,"outfit-plans",plan.id) as {status:string};
      if (result.status !== "planned") throw new WorkspaceApiError(500,"server","未能读回已恢复的计划");
      return { plan:result,syncVersion:await rev(ctx) };
    }
    case "swapBackup": {
      const a = UI_WRITE_ARGS.swapBackup.parse(args);
      const plan = await row(ctx,"outfit-plans",a.backupPlanId); dateMatches(plan,a.date); await check(ctx,"outfit-plans",plan,a.expectedRevision);
      if (plan.payload.isPrimary === true) precondition("该计划已是当前主计划");
      const primaries = (await all(ctx,"outfit-plans",a.date)).filter(p => p.payload.isPrimary === true && planStatus(p) === "planned");
      if (primaries.length > 1) precondition("当天存在多个主计划，请先整理计划");
      if (planStatus(plan) !== "planned" || (await today(ctx,a.date)).worn) precondition("只有尚未确认穿着的备选计划可以切换");
      await primary(ctx,plan);
      const result = await today(ctx,a.date);
      if (result.primary?.id !== plan.id) throw new WorkspaceApiError(500,"server","未能读回主计划");
      return { primary:result.primary,backups:result.backups,syncVersion:await rev(ctx) };
    }
    case "removePlan": {
      const a = planArgs.parse(args);
      const plan = await row(ctx,"outfit-plans",a.planId); await check(ctx,"outfit-plans",plan,a.expectedRevision);
      if (planStatus(plan) === "worn") precondition("请先取消实际穿着，再删除计划");
      return del(ctx,"outfit-plans",plan);
    }
    case "togglePackingItem": {
      const a = UI_WRITE_ARGS.togglePackingItem.parse(args);
      const entity = await row(ctx,"trip-plans",a.tripSlug);
      if (entity.payload.packingEnabled === false) return missing("打包清单不存在");
      await check(ctx,"trip-plans",entity,a.expectedRevision);
      const list = entity.payload.packingChecklist ?? entity.payload.packingChecklistItems;
      if (!Array.isArray(list)) missing("清单项不存在");
      const listRecords = (list as unknown[]).map(record);
      if (listRecords.filter(i=>String(i.id)===a.itemId).length !== 1) missing("清单项不存在或不唯一");
      const next = listRecords.map(i=>String(i.id)===a.itemId ? {...i,checked:a.checked,updatedAt:new Date().toISOString()} : i);
      const payload = {...entity.payload,packingChecklist:next,...(Array.isArray(entity.payload.packingChecklistItems)?{packingChecklistItems:next}:{})};
      await update(ctx,"trip-plans",entity,payload);
      return { list:await readItem(ctx,"trip-plans",entity.id),syncVersion:await rev(ctx) };
    }
    case "setWishlistStatus": {
      const a = UI_WRITE_ARGS.setWishlistStatus.parse(args);
      const entity = await row(ctx,"wishlist",a.id); await check(ctx,"wishlist",entity,a.expectedRevision);
      let createdGarment: unknown;
      if (a.status === "purchased" && !entity.payload.convertedGarmentId && !entity.payload.purchased) {
        const loc = await location(ctx);
        const response = committed(await ctx.command.convertWishlist({entityId:entity.id,userId:ctx.userId,deviceId:ctx.deviceId,command:{expectedRevision:entity.revision,clientMutationId:ctx.stepId("convert"),locationId:loc,payload:{needsReview:entity.payload.needsReview===true},assetMutations:[]}}));
        if (!response.entity) throw new WorkspaceApiError(500,"server","购买转入未能读回衣物");
        createdGarment = await readItem(ctx,"garments",response.entity.id);
      } else {
        // Changing a wishlist status alone must never delete a converted garment (the native undoPurchase command does).
        const payload = {...entity.payload,status:a.status === "purchased" ? "interested" : a.status,purchased:a.status === "purchased"};
        await update(ctx,"wishlist",entity,payload);
      }
      return { item:await readItem(ctx,"wishlist",entity.id),...(createdGarment?{createdGarment}:{}),syncVersion:await rev(ctx) };
    }
    case "updateWardrobeProfile": {
      const a = UI_WRITE_ARGS.updateWardrobeProfile.parse(args);
      const patchEntries = Object.entries(a.patch).filter(([, v]) => v !== undefined);
      if (!patchEntries.length) invalid("没有需要更新的偏好字段");
      for (const [, v] of patchEntries) {
        if (typeof v === "string") assertSafeFreeText(v);
        if (Array.isArray(v)) v.forEach(s => assertSafeFreeText(s));
      }
      const patch = Object.fromEntries(patchEntries);
      const response = committed(await ctx.command.upsertProfileWithRevision({
        profileType: WardrobePreferenceProfileType,
        expectedRevision: a.expectedRevision,
        clientMutationId: ctx.stepId("update-wardrobe-profile"),
        patch,
        userId: ctx.userId,
        deviceId: ctx.deviceId,
      }));
      const ent = response.entity;
      if (!ent) throw new WorkspaceApiError(500, "server", "个人偏好档案写入未返回数据");
      const { profileType: _pt, updatedAt: _ua, ...profile } = ent.payload;
      return { exists: true, revision: ent.revision, profile, updatedAt: ent.updatedAt, syncVersion: await rev(ctx) };
    }
    case "recordGarmentObservation": {
      const a = UI_WRITE_ARGS.recordGarmentObservation.parse(args);
      const entity = await row(ctx, "garments", a.garmentId);
      await check(ctx, "garments", entity, a.expectedRevision);
      assertSafeFreeText(a.observation.note);
      if (a.observation.context?.scene) assertSafeFreeText(a.observation.context.scene);
      if (a.observation.context?.outfitId) {
        const outfit = await readItem(ctx, "outfits", a.observation.context.outfitId) as { itemIds: string[] };
        if (!outfit.itemIds.includes(a.garmentId)) invalid("观察记录关联的套装不包含该衣物");
      }
      if (a.observation.context?.planId) {
        const plan = await readItem(ctx, "outfit-plans", a.observation.context.planId) as { itemIds: string[] };
        if (!plan.itemIds.includes(a.garmentId)) invalid("观察记录关联的计划不包含该衣物");
      }
      const current = readObservations(entity);
      if (current.length >= MAX_OBSERVATIONS_PER_GARMENT) {
        invalid(`单件衣物观察记录已达上限（${MAX_OBSERVATIONS_PER_GARMENT} 条），请先归并或清理旧记录`);
      }
      const observation: GarmentObservation = {
        id: ctx.stepId("observation"),
        recordedAt: new Date().toISOString(),
        ...a.observation,
      };
      const payload: Dict = { ...entity.payload, observations: [...current, observation] };
      await update(ctx, "garments", entity, payload, [], "record-observation");
      return { item: await readItem(ctx, "garments", entity.id), observation, syncVersion: await rev(ctx) };
    }
    case "updateGarmentObservation": {
      const a = UI_WRITE_ARGS.updateGarmentObservation.parse(args);
      if (
        a.resolved === undefined && a.resolvedNote === undefined &&
        a.remove !== true && a.note === undefined &&
        a.topic === undefined && a.sentiment === undefined
      ) {
        invalid("没有需要更新的观察记录字段");
      }
      if (a.note !== undefined) assertSafeFreeText(a.note);
      if (a.resolvedNote !== undefined) assertSafeFreeText(a.resolvedNote);
      const entity = await row(ctx, "garments", a.garmentId);
      await check(ctx, "garments", entity, a.expectedRevision);
      const current = readObservations(entity);
      const idx = current.findIndex((o) => o.id === a.observationId);
      if (idx < 0) return missing("观察记录不存在");
      let updated: GarmentObservation | null = null;
      let nextList: GarmentObservation[];
      if (a.remove === true) {
        nextList = current.filter((o) => o.id !== a.observationId);
      } else {
        const target = { ...current[idx]! };
        if (a.note !== undefined) target.note = a.note;
        if (a.topic === null) delete target.topic;
        else if (a.topic !== undefined) target.topic = a.topic;
        if (a.sentiment === null) delete target.sentiment;
        else if (a.sentiment !== undefined) target.sentiment = a.sentiment;
        if (a.resolved === true) target.resolvedAt = target.resolvedAt ?? new Date().toISOString();
        else if (a.resolved === false) delete target.resolvedAt;
        if (a.resolvedNote === null) delete target.resolvedNote;
        else if (a.resolvedNote !== undefined) target.resolvedNote = a.resolvedNote;
        updated = target;
        nextList = current.map((o, i) => (i === idx ? target : o));
      }
      const payload: Dict = { ...entity.payload, observations: nextList };
      await update(ctx, "garments", entity, payload, [], "update-observation");
      return {
        item: await readItem(ctx, "garments", entity.id),
        observation: updated,
        ...(a.remove === true ? { removed: true } : {}),
        syncVersion: await rev(ctx),
      };
    }
    default: return missing("未知的衣橱写操作");
  }
}
