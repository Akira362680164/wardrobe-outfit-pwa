import { projectGarmentReview } from "../workspace/garment-review.js";
import { GarmentObservationReadSchema } from "../workspace/payload-normalizer.js";
import { getColorHueFamily, COLOR_HUE_GROUPS } from "@wardrobe/domain-catalog";
import { z } from "zod";
import {
  GarmentMeasurementsSchema,
  GarmentWearProfileSchema,
  ImageForegroundBoxSchema,
  ImageProvenanceSchema,
  MAX_OBSERVATION_HIGHLIGHTS,
  OutfitLayoutMembersSchema,
  WardrobePreferenceProfileSchema,
  WardrobePreferenceProfileType,
  WeatherLocationRefSchema,
  type GarmentObservation,
  type GarmentObservationHighlight,
  type OutfitLayoutMember,
  type WorkspaceEntity,
} from "@wardrobe/cloud-contracts";
import { WorkspaceApiError } from "../workspace/errors.js";
import type { WorkspaceQueryService, WorkspaceResource } from "../workspace/query-service.js";

export type UiReadContext = { query: WorkspaceQueryService; userId: string; scopes: string[]; mode: "muse" | "dot" };
const rec = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const str = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const texts = (value: unknown): string[] => Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const opt = (v: unknown) => typeof v === "string" ? v : undefined;

const dateSchema = z.string().date();
const idSchema = z.string().uuid();
const noArgs = z.object({}).strict();
const single = z.object({ id: idSchema }).strict();
const short = z.string().max(256);
const status = z.enum(["active", "laundry", "repair", "archived"]);
const wishlistStatus = z.enum(["interested", "rejected", "archived", "purchased"]);
const verdict = z.enum(["worth_buying", "consider", "not_recommended", "unknown"]);
const filterSchema = z.object({
  query: short.optional(), category: short.optional(), subcategory: short.optional(), colorFamily: z.enum(COLOR_HUE_GROUPS.map(g=>g.id) as [string,...string[]]).optional(), color: short.optional(), season: short.optional(), status: status.optional(), locationId: short.optional(),needsReview:z.boolean().optional()
}).strict();
const listGarmentsArgs = z.object({filter: filterSchema.optional(), cursor: z.string().regex(/^(0|[1-9]\d{0,7})$/).nullable().optional(), limit: z.number().int().min(1).max(1000).default(100)}).strict();

export const UI_READ_ARGS = {
  getConnectionStatus:noArgs,getSyncVersion:noArgs,getToday:z.object({date:dateSchema.optional(),includeWeatherDetail:z.boolean().optional()}).strict(),
  listGarments:listGarmentsArgs,getGarment:single,listLocations:noArgs,
  listOutfits:z.object({source:z.enum(["all","real_photo","ai_generated"]).default("all")}).strict(),getOutfit:single,
  listPlans:z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)}).strict(),
  listPackingLists:noArgs,getPackingList:z.object({tripSlug:idSchema}).strict(),
  listWishlist:z.object({filter:z.object({status:wishlistStatus.optional(),verdict:verdict.optional()}).strict().optional()}).strict(),
  getWishlistItem:single,
  getWardrobeProfile:noArgs,
} as const;

export function visibleUiAsset(resource: string, e: WorkspaceEntity, assetId: string, variant?: "original" | "thumbnail") {
  return visibleFields(resource, e).some(field => {
    const ref = e.assetRefs?.[field];
    return ref?.assetId === assetId && (variant === undefined || ref.variants.includes(variant));
  });
}
export function imageMetadataField(e: WorkspaceEntity, row: Record<string, unknown>, prefix: "referenceOutfitImage" | "outfitRealImage"): string | undefined {
  // Existing mobile data uses fieldName + dot; older web data uses assetField + colon.
  const explicit = opt(row.assetField) ?? opt(row.fieldName), id = opt(row.id);
  const field = explicit ?? (id ? [prefix + ":" + id, prefix + "." + id].find(name => e.assetRefs?.[name]) : undefined);
  return field && (field.startsWith(prefix + ":") || field.startsWith(prefix + ".")) && field.length > prefix.length + 1 ? field : undefined;
}
function imageMetadataFields(e: WorkspaceEntity, raw: unknown, prefix: "referenceOutfitImage" | "outfitRealImage") {
  return arr(raw).map(rec).flatMap(row => imageMetadataField(e, row, prefix) ?? []);
}
export function visibleFields(resource: string, e: WorkspaceEntity): string[] {
  if (resource === "garments") {
    return [...new Set(["imageDataUrl", ...imageMetadataFields(e, e.payload.referenceOutfitImages, "referenceOutfitImage")])];
  }
  if (resource === "wishlist") return ["imageDataUrl"];
  if (resource === "outfits") {
    return [...new Set(["coverImageDataUrl", ...imageMetadataFields(e, e.payload.outfitRealImages, "outfitRealImage")])];
  }
  return [];
}
export function uiImages(resource: string, e: WorkspaceEntity, scopes: string[]) {
  if (!scopes.includes("images:read")) return [];
  const fields = visibleFields(resource, e);
  const refs = new Map<string,{variants:Set<"original"|"thumbnail">; isPrimary:boolean; foregroundBox?: unknown}>();
  for (const field of fields) {
    const ref=e.assetRefs?.[field];
    if (!ref?.variants.length) continue;
    const entry=refs.get(ref.assetId) ?? {variants:new Set<"original"|"thumbnail">(),isPrimary:false};
    for (const variant of ref.variants) entry.variants.add(variant);
    entry.isPrimary ||= field === fields[0];
    if (entry.foregroundBox === undefined && ref.foregroundBox !== undefined) entry.foregroundBox = ref.foregroundBox;
    refs.set(ref.assetId,entry);
  }
  const selected = typeof e.payload.primaryImageAssetId === "string" && refs.has(e.payload.primaryImageAssetId) ? e.payload.primaryImageAssetId : undefined;
  const primary = selected ?? [...refs].find(([,ref])=>ref.isPrimary)?.[0] ?? refs.keys().next().value;
  return [...refs].map(([assetId,ref])=>{
    const url=(variant:string)=>`./wardrobe-assets/${resource}/${e.id}/${assetId}/${variant}`;
    // Only expose provenance for the exact currently bound, authorized asset.
    const provenance=ImageProvenanceSchema.safeParse(rec(e.payload.imageProvenanceByAssetId)[assetId]);
    const foregroundBox=ImageForegroundBoxSchema.safeParse(ref.foregroundBox);
    return {assetId,thumbUrl:url(ref.variants.has("thumbnail")?"thumbnail":"original"),originalUrl:url(ref.variants.has("original")?"original":"thumbnail"),expiresAt:"9999-12-31T23:59:59Z",isPrimary:assetId===primary,...(provenance.success?{provenance:provenance.data}:{}),...(foregroundBox.success?{foregroundBox:foregroundBox.data}:{})};
  });
}

function base(e: WorkspaceEntity, resource: string, scopes: string[]) {
  const p=e.payload;
  const c=rec(p.colors);
  const colors = c.mode === "main_with_accent" ? { mode:c.mode, primary:str(c.primary), accents:texts(c.accents) } : c.mode==="multicolor" ? { mode:c.mode, primaries:texts(c.primaries) } : { mode:"single", primary:str(c.primary,"未标注") };
  const t=rec(p.temperatureRange);
  return {
    id:e.id, revision:e.revision, name:str(p.name), category:str(p.category,"tops"), subcategory:opt(p.subcategory), colors, seasons:texts(p.seasons), styles:texts(p.styles),
    temperatureRange:Object.keys(t).length ? {minC:num(t.minC),maxC:num(t.maxC)} : undefined,
    productColorName:opt(p.productColorName), productColorCode:opt(p.productColorCode), material:opt(p.material), notes:opt(p.notes), price:num(p.price), productUrl:opt(p.productUrl), images:uiImages(resource,e,scopes),
    createdAt:e.createdAt, updatedAt:e.updatedAt,
  };
}
function parseObservations(raw: unknown): GarmentObservation[] {
  return arr(raw).flatMap((entry) => {
    const parsed = GarmentObservationReadSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}
function observationPriority(o: GarmentObservation): number {
  if (o.sentiment === "negative") return 0;
  if ((o.topic === "comfort" || o.topic === "condition" || o.topic === "fit") && o.sentiment !== "positive") return 0;
  if (o.sentiment === "positive") return 2;
  return 1;
}
function observationHighlights(observations: GarmentObservation[]): GarmentObservationHighlight[] {
  return observations
    .filter((o) => !o.resolvedAt)
    .sort((a, b) => {
      const pDiff = observationPriority(a) - observationPriority(b);
      if (pDiff !== 0) return pDiff;
      return b.recordedAt.localeCompare(a.recordedAt);
    })
    .slice(0, MAX_OBSERVATION_HIGHLIGHTS)
    .map((o) => ({
      id: o.id,
      recordedAt: o.recordedAt,
      ...(o.observedAt ? { observedAt: o.observedAt } : {}),
      source: o.source,
      ...(o.topic ? { topic: o.topic } : {}),
      ...(o.sentiment ? { sentiment: o.sentiment } : {}),
      ...(o.context?.scene ? { scene: o.context.scene } : {}),
      note: o.note,
    }));
}
export function filterLayoutMembers(raw: unknown, itemIds: readonly string[]): OutfitLayoutMember[] | undefined {
  const parsed = OutfitLayoutMembersSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const allowed = new Set(itemIds);
  const filtered = parsed.data.filter((m) => allowed.has(m.garmentId));
  return filtered.length ? filtered : undefined;
}
export function projectGarment(e: WorkspaceEntity, scopes: string[], opts: { includeFullObservations?: boolean } = {}) {
  const p=e.payload, a=rec(p.aiStyleAdvice);
  // Do not expose malformed historic values or unknowable data as verified cm.
  const measurements=GarmentMeasurementsSchema.safeParse(p.measurements);
  const wearProfile=GarmentWearProfileSchema.safeParse(p.wearProfile);
  const observations=parseObservations(p.observations);
  const unresolvedCount=observations.filter((o)=>!o.resolvedAt).length;
  const highlights=observationHighlights(observations);
  return {
    ...base(e,"garments",scopes), ...(measurements.success ? {measurements:measurements.data} : {}),
    ...(wearProfile.success ? {wearProfile:wearProfile.data} : {}),
    ...(observations.length ? {observationCount:observations.length} : {}),
    ...(unresolvedCount ? {unresolvedObservationCount:unresolvedCount} : {}),
    ...(opts.includeFullObservations ? (observations.length ? {observations} : {}) : (highlights.length ? {observationHighlights:highlights} : {})),
    formality:num(p.formality), warmth:num(p.warmth), fitNotes:opt(p.fitNotes), locationId:str(p.locationId,"home"),
    status:status.safeParse(p.status).data ?? "active", wornDates:texts(p.wornDates), ...projectGarmentReview(p),
    aiStyleAdvice:typeof a.summary==="string" ? {summary:a.summary,scenes:texts(a.scenes),pairingTips:texts(a.pairingTips),avoidTips:texts(a.avoidTips),generatedAt:str(a.generatedAt)} : undefined,
  };
}
function legacyNumber(e: WorkspaceEntity) {
  if (typeof e.payload.legacyItemId === "number" && Number.isSafeInteger(e.payload.legacyItemId)) return e.payload.legacyItemId;
  let hash=2166136261;
  for (const char of e.id) hash=Math.imul(hash^char.charCodeAt(0),16777619);
  return Math.abs(hash)||1;
}
export type UiRelations = {garments:WorkspaceEntity[]; outfits:WorkspaceEntity[]};
export function resolveUiGarmentIds(values: unknown, garments: WorkspaceEntity[]): string[] {
  const owned=new Set(garments.map(e=>e.id));
  const ids=new Map<number,string|null>();
  for (const e of garments) {
    const n=legacyNumber(e);
    ids.set(n, ids.has(n) ? null : e.id);
  }
  return [...new Set(arr(values).flatMap(v => {
    const id=typeof v==="number" ? ids.get(v) : typeof v==="string" && owned.has(v) ? v : null;
    return id ? [id] : [];
  }))];
}
export function projectOutfit(e: WorkspaceEntity, scopes: string[], garments: WorkspaceEntity[]) {
  const p=e.payload;
  const images=uiImages("outfits",e,scopes);
  const itemIds=resolveUiGarmentIds(p.garmentIds ?? p.legacyItemIds ?? p.itemIds,garments);
  const layoutMembers=filterLayoutMembers(p.layoutMembers,itemIds);
  return {id:e.id,revision:e.revision,name:str(p.name),scene:str(p.activity,str(p.scene)),favorite:p.favorite===true,source:p.source==="ai" || p.source==="ai_generated" ? "ai_generated" : "real_photo",
    coverImage:images.find(r=>r.isPrimary) ?? null,
    images,
    itemIds,...(layoutMembers?{layoutMembers}:{}),createdAt:e.createdAt,updatedAt:e.updatedAt};
}
export function projectWishlist(e: WorkspaceEntity, scopes:string[], garments:WorkspaceEntity[]) {
  const p=e.payload, a=rec(p.aiAssessment ?? p.assessment);
  const converted=resolveUiGarmentIds([p.convertedGarmentId ?? p.convertedItemId],garments)[0];
  return {
    ...base(e,"wishlist",scopes), status:p.purchased===true ? "purchased" : wishlistStatus.safeParse(p.status).data ?? "interested", convertedGarmentId:converted,
    assessment:typeof a.summary==="string" ? { score:num(a.score),verdict:verdict.safeParse(a.verdict).data ?? "unknown",summary:a.summary,
      matchReasons:texts(a.matchReasons),conflictReasons:texts(a.conflictReasons),similarOwnedItemIds:resolveUiGarmentIds(a.similarOwnedItemIds,garments),
      suggestedOutfits:arr(a.suggestedOutfits).map(rec).map(x=>{
        const soIds=resolveUiGarmentIds(x.itemIds,garments);
        const soLayout=filterLayoutMembers(x.layoutMembers,soIds);
        return {title:str(x.title),itemIds:soIds,reason:str(x.reason),...(soLayout?{layoutMembers:soLayout}:{})};
      }),generatedAt:str(a.generatedAt) } : undefined
  };
}
export function projectPlan(e: WorkspaceEntity, relations: UiRelations) {
  const p=e.payload, worn=p.status==="worn"||p.worn===true;
  const outfit=relations.outfits.find(o=>o.id===(worn ? p.actualOutfitId ?? p.outfitId : p.outfitId));
  const itemIds=resolveUiGarmentIds(worn && Array.isArray(p.actualGarmentIds) ? p.actualGarmentIds : p.garmentIds ?? p.itemIds ?? outfit?.payload.garmentIds ?? outfit?.payload.legacyItemIds ?? outfit?.payload.itemIds,relations.garments);
  const rawLayout=worn ? (Array.isArray(p.actualLayoutMembers) ? p.actualLayoutMembers : (p.layoutMembers ?? outfit?.payload.layoutMembers)) : (p.layoutMembers ?? outfit?.payload.layoutMembers);
  const layoutMembers=filterLayoutMembers(rawLayout,itemIds);
  return { id:e.id, revision:e.revision, date:str(p.date), role:p.isPrimary===true || (p.isPrimary===undefined && p.role==="primary") ? "primary" : "backup",
    status:worn ? "worn" : p.status==="skipped" ? "skipped" : "planned",
    title:str(p.title,str(outfit?.payload.name,"穿搭计划")), scene:opt(p.scene) ?? opt(outfit?.payload.activity), outfitId:outfit?.id, itemIds, ...(layoutMembers?{layoutMembers}:{}), notes:opt(p.notes), updatedAt:e.updatedAt };
}
export function hasPackingList(e: WorkspaceEntity): boolean {
  return e.payload.packingEnabled === true || (e.payload.packingEnabled !== false && arr(e.payload.packingChecklist ?? e.payload.packingChecklistItems).length > 0);
}
export function projectPacking(e: WorkspaceEntity, garments: WorkspaceEntity[]) {
  const p=e.payload;
  const parsedLoc=WeatherLocationRefSchema.safeParse(p.weatherLocation);
  const weatherLocation=parsedLoc.success?{locationId:parsedLoc.data.locationId,displayName:parsedLoc.data.displayName,timezone:parsedLoc.data.timezone}:null;
  return {tripSlug:e.id,title:str(p.title),dates:[str(p.startDate),str(p.endDate)].filter(Boolean).join(" – "),locationSummary:str(p.locationSummary, str(p.destination)),weatherLocation,revision:e.revision,updatedAt:e.updatedAt,
    items:arr(p.packingChecklist ?? p.packingChecklistItems).map(rec).filter(item=>typeof item.id==="string").map(item=>({id:str(item.id),garmentId:resolveUiGarmentIds([item.garmentId ?? item.itemId],garments)[0],label:str(item.label),day:texts(item.dateKeys).join(" / ") || opt(item.day),category:opt(item.category),checked:item.checked===true}))};
}
export async function allUiEntities(ctx:UiReadContext,resource:WorkspaceResource,dates?:{startDate:string;endDate:string}) {
  const items: WorkspaceEntity[]=[];
  let cursor:string|undefined;
  do {
    const page=await ctx.query.list({resource,userId:ctx.userId,limit:200,cursor,...dates});
    items.push(...page.items);
    cursor=page.nextCursor;
  } while(cursor);
  return items;
}
export async function uiRelations(ctx:UiReadContext):Promise<UiRelations> {
  const garments=await allUiEntities(ctx,"garments");
  const outfits=await allUiEntities(ctx,"outfits");
  return {garments,outfits};
}
function detail(ctx:UiReadContext,resource:WorkspaceResource,id:string) {return ctx.query.detail({resource,id,userId:ctx.userId}).then(r=>r.data);}
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai"}).format(new Date());
export async function readUiAction(action:string,args:Record<string,unknown>,ctx:UiReadContext):Promise<unknown> {
  if (!ctx.scopes.includes("wardrobe:read")) throw new WorkspaceApiError(403,"auth","当前授权不包含衣橱读取权限");
  const sync=()=>ctx.query.serverRevision(ctx.userId);
  if(action==="getConnectionStatus" || action==="getSyncVersion"){
    noArgs.parse(args); const syncVersion=await sync(), updatedAt=new Date().toISOString();
    return action==="getConnectionStatus" ? {mode:ctx.mode,connected:true,scopes:ctx.scopes,syncVersion,lastSyncedAt:updatedAt} : {syncVersion,updatedAt};
  }
  if(action==="getGarment"){return projectGarment(await detail(ctx,"garments",single.parse(args).id),ctx.scopes,{includeFullObservations:true});}
  if(action==="getWardrobeProfile"){
    noArgs.parse(args);
    const profiles=await allUiEntities(ctx,"profiles");
    const row=profiles.find(e=>e.payload.profileType===WardrobePreferenceProfileType);
    if(!row)return {exists:false,revision:0,profile:{},updatedAt:null};
    const {profileType:_pt,updatedAt:_ua,...rest}=row.payload;
    const parsed=WardrobePreferenceProfileSchema.strip().safeParse(rest);
    return {exists:true,revision:row.revision,profile:parsed.success?parsed.data:{},updatedAt:row.updatedAt};
  }
  if(action==="listGarments"){
    const input=listGarmentsArgs.parse(args), filter=input.filter??{}, q=filter.query?.trim().toLowerCase();
    const rawGarments=await allUiEntities(ctx,"garments");
    const matched=rawGarments.flatMap(e=>{
      const g=projectGarment(e,ctx.scopes,{includeFullObservations:false});
      if(q){
        const obsText=parseObservations(e.payload.observations).map(o=>o.note).join(" ");
        const hay=[g.name,g.material,g.notes,g.category,g.subcategory,g.productColorName,g.productColorCode,obsText].join(" ").toLowerCase();
        if(!hay.includes(q))return [];
      }
      if(filter.needsReview!==undefined && (g.needsReview===true)!==filter.needsReview)return [];
      if(filter.category && g.category!==filter.category)return [];
      if(filter.subcategory && g.subcategory!==filter.subcategory)return [];
      if(filter.colorFamily && ![g.colors.primary,...(g.colors.accents??[]),...(g.colors.primaries??[])].some(c=>typeof c==="string" && getColorHueFamily(c)===filter.colorFamily))return [];
      if(filter.status && g.status!==filter.status)return [];
      if(filter.locationId && g.locationId!==filter.locationId)return [];
      if(filter.season && !(g.seasons.includes(filter.season)||g.seasons.includes("all")))return [];
      if(filter.color && ![g.colors.primary,...(g.colors.accents??[]),...(g.colors.primaries??[])].includes(filter.color))return [];
      return [g];
    });
    const all=rawGarments.map(e=>projectGarment(e,ctx.scopes,{includeFullObservations:false}));
    const offset=Number(input.cursor??0);
    return {items:matched.slice(offset,offset+input.limit),nextCursor:offset+input.limit<matched.length ? String(offset+input.limit):null,total:matched.length,
      stats:{total:all.length,laundry:all.filter(g=>g.status==="laundry").length,repair:all.filter(g=>g.status==="repair").length,archived:all.filter(g=>g.status==="archived").length},syncVersion:await sync()};
  }
  if(action==="listLocations"){
    noArgs.parse(args); const items=(await allUiEntities(ctx,"locations")).map(e=>({id:str(e.payload.dexieId,e.id),name:str(e.payload.name),note:opt(e.payload.note),sortOrder:num(e.payload.sortOrder)??0})).sort((a,b)=>a.sortOrder-b.sortOrder);
    return {items,syncVersion:await sync()};
  }
  if(action==="getOutfit"){
    const id=single.parse(args).id;
    const e=await detail(ctx,"outfits",id);
    const garments=await allUiEntities(ctx,"garments");
    return projectOutfit(e,ctx.scopes,garments);
  }
  if(action==="listOutfits"){
    const {source}=UI_READ_ARGS.listOutfits.parse(args), {garments,outfits}=await uiRelations(ctx);
    return {items:outfits.map(e=>projectOutfit(e,ctx.scopes,garments)).filter(o=>source==="all"||o.source===source),syncVersion:await sync()};
  }
  if(action==="getWishlistItem"){
    const id=single.parse(args).id;
    const e=await detail(ctx,"wishlist",id);
    const garments=await allUiEntities(ctx,"garments");
    return projectWishlist(e,ctx.scopes,garments);
  }
  if(action==="listWishlist"){
    const {filter}=UI_READ_ARGS.listWishlist.parse(args);
    const rows=await allUiEntities(ctx,"wishlist");
    const garments=await allUiEntities(ctx,"garments");
    const items=rows.map(e=>projectWishlist(e,ctx.scopes,garments)).filter(w=>(!filter?.status||w.status===filter.status)&&(!filter?.verdict||w.assessment?.verdict===filter.verdict));
    return {items,total:items.length,syncVersion:await sync()};
  }
  if(action==="getPackingList"){
    const {tripSlug}=UI_READ_ARGS.getPackingList.parse(args);
    const e=await detail(ctx,"trip-plans",tripSlug);
    if(!hasPackingList(e))throw new WorkspaceApiError(404,"not_found","打包清单不存在");
    const garments=await allUiEntities(ctx,"garments");
    return projectPacking(e,garments);
  }
  if(action==="listPackingLists"){
    noArgs.parse(args);
    const rows=await allUiEntities(ctx,"trip-plans");
    const garments=await allUiEntities(ctx,"garments");
    return {items:rows.filter(hasPackingList).map(e=>projectPacking(e,garments)),syncVersion:await sync()};
  }
  if(action==="listPlans"){
    const {month}=UI_READ_ARGS.listPlans.parse(args);
    const d=new Date(`${month}-01T12:00:00Z`);d.setUTCMonth(d.getUTCMonth()+1);d.setUTCDate(0);
    const plans=await allUiEntities(ctx,"outfit-plans",{startDate:month+"-01",endDate:d.toISOString().slice(0,10)});
    const relations=await uiRelations(ctx);
    return {month,items:plans.map(e=>projectPlan(e,relations)),syncVersion:await sync()};
  }
  if(action==="getToday"){
    const {date=today()}=UI_READ_ARGS.getToday.parse(args);
    const plans=await allUiEntities(ctx,"outfit-plans",{startDate:date,endDate:date});
    const relations=await uiRelations(ctx);
    const trips=await allUiEntities(ctx,"trip-plans");
    const rows=plans.map(e=>projectPlan(e,relations)), trip=trips.filter(e=>str(e.payload.endDate)>=date && hasPackingList(e)).sort((a,b)=>str(a.payload.startDate).localeCompare(str(b.payload.startDate)))[0];
    const pack=trip?projectPacking(trip,relations.garments):null;
    // Weather is enriched after the business read transaction by AgentWeatherService,
    // so its shared cache can safely perform separate provider writes.
    return {date,weather:null,primary:rows.find(p=>p.role==="primary"&&p.status!=="skipped")??null,backups:rows.filter(p=>p.role==="backup"&&p.status!=="skipped"),worn:rows.find(p=>p.status==="worn")??null,
      nextTrip:pack?{tripSlug:pack.tripSlug,title:pack.title,dates:pack.dates,locationSummary:pack.locationSummary,checked:pack.items.filter(x=>x.checked).length,total:pack.items.length}:null,latestPush:null,syncVersion:await sync()};
  }
  throw new WorkspaceApiError(404,"not_found","未知的衣橱操作");
}
