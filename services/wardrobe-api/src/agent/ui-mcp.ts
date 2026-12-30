import { createHash } from "node:crypto";
import { z } from "zod";
import { type AssetService } from "../assets/service.js";
import { WorkspaceApiError } from "../workspace/errors.js";
import { UI_UPLOAD_ACTIONS, NORMAL_UI_REQUEST_LIMIT, IMAGE_WRITE_REQUEST_LIMIT } from "./ui-image-write.js";
import type { PersonalAgentGrant,PersonalAgentGrantService } from "./grants.js";
import { UI_READ_ARGS } from "./ui-read.js";
import { UI_WRITE_ARGS } from "./ui-write.js";
import { type AgentWeatherServiceLike, WEATHER_READ_ARGS, WEATHER_WRITE_ARGS } from "./ui-weather.js";
import { executeUiAction, downloadUiAsset, uiAssetSchema, uiErrorResult, UI_IMAGE_WRITE_ACTIONS, type UiMode } from "./ui-service.js";

type JsonSchema = Record<string,unknown>;
// Convert only the small Zod v3 subset in our real UI contracts. If an action
// introduces an unsupported type, fail discovery/test rather than silently lie.
export function jsonSchema(s:z.ZodTypeAny):JsonSchema {
  if(s instanceof z.ZodOptional) return jsonSchema(s.unwrap());
  if(s instanceof z.ZodDefault) return {...jsonSchema(s.removeDefault()),default:s._def.defaultValue()};
  if(s instanceof z.ZodNullable) return {anyOf:[jsonSchema(s.unwrap()),{type:"null"}]};
  if(s instanceof z.ZodEffects) return jsonSchema(s.innerType()); // server still enforces refinements
  if(s instanceof z.ZodObject) {
    const entries=Object.entries(s.shape) as Array<[string,z.ZodTypeAny]>;
    const required=entries.filter(([,v])=>!(v instanceof z.ZodOptional||v instanceof z.ZodDefault)).map(([k])=>k);
    return {type:"object",properties:Object.fromEntries(entries.map(([k,v])=>[k,jsonSchema(v)])),...(required.length?{required}:{}),additionalProperties:s._def.unknownKeys!=="strict"?true:false};
  }
  if(s instanceof z.ZodString) {
    const out:JsonSchema={type:"string"};
    for(const check of s._def.checks) {
      if(check.kind==="min")out.minLength=check.value;
      else if(check.kind==="max")out.maxLength=check.value;
      else if(check.kind==="regex")out.pattern=check.regex.source;
      else if(check.kind==="uuid"||check.kind==="date")out.format=check.kind;
      else if(check.kind==="datetime")out.format="date-time";
      else if(check.kind!=="trim")throw new Error("Unsupported MCP string constraint");
    }
    return out;
  }
  if(s instanceof z.ZodNumber) {
    const out:JsonSchema={type:s.isInt?"integer":"number"};
    for(const check of s._def.checks) {
      if(check.kind==="min")out[check.inclusive?"minimum":"exclusiveMinimum"]=check.value;
      else if(check.kind==="max")out[check.inclusive?"maximum":"exclusiveMaximum"]=check.value;
      else if(check.kind!=="int"&&check.kind!=="finite")throw new Error("Unsupported MCP number constraint");
    }
    return out;
  }
  if(s instanceof z.ZodBoolean)return {type:"boolean"};
  if(s instanceof z.ZodEnum)return {type:"string",enum:s.options};
  if(s instanceof z.ZodLiteral)return {const:s.value,type:typeof s.value};
  if(s instanceof z.ZodArray) return {type:"array",items:jsonSchema(s.element),...(s._def.minLength?{minItems:s._def.minLength.value}:{}),...(s._def.maxLength?{maxItems:s._def.maxLength.value}:{})};
  if(s instanceof z.ZodDiscriminatedUnion)return {oneOf:s.options.map((v:z.ZodTypeAny)=>jsonSchema(v))};
  if(s instanceof z.ZodUnion)return {anyOf:s.options.map((v:z.ZodTypeAny)=>jsonSchema(v))};
  throw new Error("Unsupported MCP schema type");
}

const MAX_CHUNK_BYTES=1024*1024;
const MAX_IMAGE_BYTES=16*1024*1024; // covers the existing 15 MiB storage + 8 MiB legacy ingest limits
const RESPONSE_BUDGET=9*1024*1024; // entire MCP envelope, including legacy text echo and native image block
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const imageArgs=uiAssetSchema.extend({variant:z.enum(["thumbnail","original"]).default("thumbnail"),
  offset:z.number().int().min(0).max(MAX_IMAGE_BYTES).default(0),
  limitBytes:z.number().int().min(1).max(MAX_CHUNK_BYTES).default(MAX_CHUNK_BYTES),
  expectedSha256:sha.optional()}).strict();
const descriptions:Record<string,string>={
  getConnectionStatus:"Check private owner authorization and server sync version.",
  getSyncVersion:"Read the authoritative monotonic business syncVersion. Compare before and after a multi-call cache refresh; retry if changed.",
  getToday:"Read wardrobe plans, confirmed wear, next trip, QWeather city and actual daily forecast for the selected date (date is optional; Asia/Shanghai). The actual day also returns three independently city-resolved forecastDays (today/tomorrow/day after tomorrow); current temperatures are today only. Future cards may include real 07:00–19:00 hourly feelsLikeRange when all 13 points exist. Set includeWeatherDetail=true for exact local date hourly forecasts and actual daily details; missing fields are unknown. The optional detail independently returns local-standard AQI current for today or daily forecast for future dates where available. Never infer missing forecast data. Weather changes independently of business syncVersion; refresh getToday even if syncVersion stays unchanged. Includes weatherLocationSettings.dateOverrides with independent revisions for requested date and three authority dates, even when empty. Explicit date overrides take priority over travel, then the old temporary/home/default fallback.",
  searchWeatherLocations:"Search QWeather city choices by name. Use the returned locationId when the owner confirms a city.",
  listWeatherOverrides:"List this owner's exact date weather location overrides within [startDate, endDate] (max 366 days, DB-only, paginated by cursor, no QWeather HTTP calls). Set includeCleared=true to include cleared tombstones; coordinates are never returned.",
  setWeatherLocation:"Set or clear this owner’s explicitly selected city for one exact YYYY-MM-DD date (kind=date_override and date required). Always use date_override for today alone, tomorrow alone, day after tomorrow, or a named date; read that date’s independent dateOverrides revision via getToday. Clearing locationId=null clears only that date and restores travel > old temporary > home/default. Use kind=temporary_override only if owner explicitly wants both today AND tomorrow (legacy range); home_city sets usual home. Use confirmed locationId or null and a stable unique UUID mutation ID; does not use GPS.",
  getWardrobeProfile:"Read this owner's long-term wardrobe preference profile (profileType=wardrobe_preferences). Returns {exists:false,revision:0,profile:{},updatedAt:null} when unset without creating an empty row.",
  updateWardrobeProfile:"Create (expectedRevision=0) or patch (expectedRevision=current revision) this owner's wardrobe preference profile with strict optimistic locking. Use null to clear a single field, omit to preserve.",
  recordGarmentObservation:"Append an open-ended wear/fit/condition/layering/styling observation (max 80 per garment) with expectedRevision and unique clientMutationId. Never embed data: URIs or signed URLs; keep owner wording faithful without collapsing into an average score.",
  updateGarmentObservation:"Mark resolved/unresolved, attach resolvedNote, edit note/topic/sentiment, or remove a specific observation on a garment at expectedRevision. Guardrail: preserve source=owner records unless the owner explicitly asks to edit or remove them.",
  listGarments:"List authoritative garments by filter and opaque cursor; use nextCursor until null. Data includes syncVersion, stats, optional wearProfile, observationCount, unresolvedObservationCount, and up to 5 risk-prioritized unresolved observationHighlights (filter.query also matches observation notes). Use optional filter.needsReview for the genuine outstanding review queue.",
  getGarment:"Read one garment DTO by its business UUID, including available entity-bound images (with optional foregroundBox for new transparent uploads), optional verified finished-garment measurements (cm), optional wearProfile (with sparse 10-axis styleAffinity), full observations[], and actual reviewIssues (legacy unknown reason remains explicit).",
  listLocations:"Read owner storage locations.",
  listOutfits:"Read owner outfits filtered by source.",
  getOutfit:"Read one outfit DTO by UUID.",
  listPlans:"Read planned and confirmed outfits in a calendar month (YYYY-MM).",
  listPackingLists:"Read owner packing lists.",
  getPackingList:"Read one trip packing list by tripSlug UUID.",
  listWishlist:"Read wishlist items filtered by purchase status or assessment verdict.",
  getWishlistItem:"Read one wishlist item DTO by UUID.",
  updateGarment:"Patch a garment with its current expectedRevision (including optional public HTTPS productUrl, formality 1–5, warmth 1–5, fitNotes, aiStyleAdvice, and wearProfile with sparse layer/scene suitability, functional features, and 10-axis styleAffinity); use a unique stable clientMutationId and retry exactly the same request on transport failure. wearProfile merges by sub-section (omit to preserve, sub-key/sub-section null to clear, top-level null to clear all). Optional measurements are a complete replacement of verified actual garment dimensions in cm (official chart for exact purchased size or owner measured). Omit to preserve; null to explicitly clear. Never infer cm from an image or a body sizing chart. Explicit review requires a complete reviewIssues decision snapshot with prior reasons preserved, expectedRevision and clientMutationId; ordinary edits never dismiss outstanding issues; optional skipped uncertainty clears only that field. Optional candidateDetails and confidence are actual AI estimates, never fabricated; ownerNote can record an explicitly provided owner correction note while retaining pending status.",
  deleteGarment:"Delete a garment at the requested expectedRevision. The same mutation ID replays the original receipt.",
  appendGarmentImage:"Append one verified original JPEG/PNG/WebP image (8 MiB max, standard base64) to an existing owned garment at its expectedRevision. makePrimary=true promotes the new image without deleting the previous primary or other images; false leaves current primary unchanged. Retry identical clientMutationId for the same action.",
  createWishlistItem:"Save a new own wishlist item with verified category/colors/optional attributes and public product URL, optional owner-linked assessment and optional original image up to 8 MiB (images:read required only when image is included). Starts interested; setWishlistStatus purchased converts once without requiring a storage location. Same clientMutationId replays.",
  upsertPackingList:"Create a private trip packing list (title/startDate/endDate; omit tripSlug/revision) or update an existing owner trip by tripSlug and expectedRevision. Supports optional weatherLocation (omit to preserve, null to clear, confirmed QWeather object to set travel city). Items are incremental upserts; omit id for new item, existing id for edit. Omitted checked preserves prior check state. Explicit removeItemIds is the ONLY removal. Re-enables a tombstoned packing list. Linked garmentId must be an owned UUID. No real travel booking.",
  deletePackingList:"Disable (tombstone) an existing packing list by tripSlug and expectedRevision without deleting the underlying trip-plans record or weatherLocation. Can be re-enabled later with upsertPackingList.",
  updateImageProvenance:"Update or clear provenance metadata scoped to one exact owned (resource, entityId, assetId) binding at expectedRevision; requires images:read.",
  setDailyRecommendations:"Atomically save one primary and exactly two distinct backup outfits for a date, using verified owned garment UUIDs, optional saved outfitIds, optional structured layoutMembers (layerRole/layerOrder/bodyZone for accurate multi-layer collage ordering) and optional notes for layering rationale. Supply the complete set of existing planned {planId,expectedRevision} from getToday and replaceExisting=true only with authority to replace old unconfirmed plans. Reject if wear is already recorded; never touch confirmed history. One stable mutation ID.",
  createOutfit:"Save a new owned outfit from unique existing garment UUIDs, source ai_generated or real_photo, name, optional scene, optional layoutMembers (layerRole/layerOrder/bodyZone), and optional verified original JPEG/PNG/WebP coverImage up to 8 MiB (images:read required only when coverImage is included). Creates a collection, not a daily plan; use adoptRecommendation after saving to plan a date. Retry identical clientMutationId.",
  setPrimaryImage:"Change which existing garment image is primary; requires owned, visible image asset and current revision.",
  deleteGarmentImage:"Remove an existing garment image; requires owned, visible image asset and current revision.",
  adoptRecommendation:"Adopt a recommendation as the primary plan for date; itemIds must be unique, existing garment UUIDs. Accepts optional layoutMembers and notes.",
  markWorn:"Record actual wear for a date; use an existing planId and its expectedRevision, or provide garments/outfit for a new plan.",
  cancelWorn:"Cancel a confirmed wear and restore its plan, checking plan revision.",
  swapBackup:"Promote an existing backup plan for this date; pass its current expectedRevision.",
  removePlan:"Delete a plan at its current revision; cancel actual wear before deleting a worn plan.",
  togglePackingItem:"Set a single packing checklist item to checked/unchecked on the requested trip and expectedRevision.",
  updateOutfit:"Update one outfit's name, scene, itemIds, layoutMembers (null clears), favorite flag, or coverImage at its current revision. Changing itemIds or layoutMembers preserves worn historical snapshots (actualGarmentIds/actualLayoutMembers) on already-worn plans. coverImage requires images:read (text-only edits do not); replacing preserves the previous cover in images[]; null removes the cover binding.",
  deleteOutfit:"Delete one outfit at its current revision.",
  updateWishlistItem:"Update wishlist item attributes (including optional public HTTPS productUrl, assessment, and optional image up to 8 MiB JPEG/PNG/WebP or null to clear) at its current revision, including valid garment category/subcategory combinations. image requires images:read (text-only edits do not); omit image to preserve existing picture.",
  setWishlistStatus:"Set wishlist status at current revision; purchased converts to an owned garment once without asking for a storage location; keeps compatibility defaults and existing data.",
  deleteWishlistItem:"Delete a wishlist item at its current revision.",
  getWardrobeImage:"Read private image bytes by exact owner resource/entityId/assetId. Defaults to thumbnail. Returns up to 1 MiB decoded bytes in base64 plus full and chunk SHA-256, totalBytes, offset, nextOffset. For original larger than one chunk, pass nextOffset and same expectedSha256 on every subsequent call; reconstruct in order and verify full SHA-256. No public URLs."
};
const reads=Object.keys({...UI_READ_ARGS,...WEATHER_READ_ARGS}),writes=Object.keys({...UI_WRITE_ARGS,...WEATHER_WRITE_ARGS});
const schemaByName:Record<string,z.ZodTypeAny>={...UI_READ_ARGS,...UI_WRITE_ARGS,...WEATHER_READ_ARGS,...WEATHER_WRITE_ARGS,getWardrobeImage:imageArgs};
const readNames=new Set(reads),writeNames=new Set(writes);
const destructive=new Set(["deleteGarment","deleteGarmentImage","deleteOutfit","deleteWishlistItem","deletePackingList","removePlan","upsertPackingList","setDailyRecommendations","updateGarmentObservation"]);
const mutates=(name:string)=>writeNames.has(name);
const toolCatalog=Object.entries(schemaByName).map(([name,schema])=>{
  const inputSchema=jsonSchema(schema);
  if(name==="adoptRecommendation"||name==="markWorn"||name==="createOutfit") {
    const props=inputSchema.properties as Record<string,JsonSchema>;
    const prop=name==="markWorn"?"garmentIds":"itemIds";if(props[prop])props[prop]={...props[prop],uniqueItems:true};
  }
  if(name==="updateOutfit"){
    const patchProps=(inputSchema.properties as Record<string,any>)?.patch?.properties;
    if(patchProps?.itemIds)patchProps.itemIds={...patchProps.itemIds,uniqueItems:true};
  }
  if(name==="setDailyRecommendations"){
    const p=inputSchema.properties as Record<string,any>;
    p.primary.properties.itemIds.uniqueItems=true;p.backups.items.properties.itemIds.uniqueItems=true;
  }
  return {name,description:descriptions[name],inputSchema,annotations:{readOnlyHint:!mutates(name),destructiveHint:destructive.has(name),idempotentHint:true,openWorldHint:false}};
});
export function uiMcpTools(scopes:string[]) {
  if(!scopes.includes("wardrobe:read"))return [];
  return toolCatalog.filter(t=>{
    if(t.name==="getWardrobeImage")return scopes.includes("images:read");
    if(writeNames.has(t.name))return scopes.includes("wardrobe:write")&&(!UI_IMAGE_WRITE_ACTIONS.has(t.name)||scopes.includes("images:read"));
    return true;
  });
}
export function isUiMcpTool(name:string){return readNames.has(name)||writeNames.has(name)||name==="getWardrobeImage";}

type McpContent = {type:"text",text:string}|{type:"image",data:string,mimeType:string};
function asMcpResult(body:Record<string,unknown>, image?:McpContent, committed=false) {
  const text: McpContent={type:"text",text:JSON.stringify(body)};
  const result={content:image?[text,image]:[text],structuredContent:body,isError:"error" in body};
  if(Buffer.byteLength(JSON.stringify(result),"utf8")>RESPONSE_BUDGET) {
    const bounded={error:{code:"response_too_large",message:committed?
      "写入已提交，但结果超过安全响应上限。请重新读取权威数据确认，不要更换操作编号重发。":
      "衣橱返回数据超过安全响应上限，请缩小筛选范围或分页后重试。",...(committed?{committed:true}:{})}};
    return {content:[{type:"text" as const,text:JSON.stringify(bounded)}],structuredContent:bounded,isError:true};
  }
  return result;
}
async function imageChunk(grants:PersonalAgentGrantService,grant:PersonalAgentGrant,assets:AssetService,args:Record<string,unknown>) {
  const p=imageArgs.parse(args);
  if(p.offset>0 && !p.expectedSha256) throw new WorkspaceApiError(422,"invalid_request","后续分块必须提供首块返回的 expectedSha256");
  const {offset,limitBytes,expectedSha256,...asset}=p;
  const source=await downloadUiAsset(grants,grant,assets,asset);
  try {
    if(!sha.safeParse(source.sha256).success||!Number.isSafeInteger(source.sizeBytes)||source.sizeBytes<=0||source.sizeBytes>MAX_IMAGE_BYTES) throw new WorkspaceApiError(422,"invalid_request","图片元数据或大小超出安全读取范围");
    if(expectedSha256 && expectedSha256!==source.sha256) throw new WorkspaceApiError(409,"conflict","图片已变化，请从第一块重新读取");
    if(offset>=source.sizeBytes)throw new WorkspaceApiError(422,"invalid_request","图片分块偏移超出文件大小");
    const end=Math.min(offset+limitBytes,source.sizeBytes);
    const parts:Buffer[]=[];const full=createHash("sha256");let pos=0;
    // Stream and hash the full bounded immutable source, but only retain this
    // requested chunk; no 8 MiB base64 blob is ever held in the MCP envelope.
    for await(const data of source.stream) {
      const buf=Buffer.isBuffer(data)?data:Buffer.from(data);full.update(buf);
      if(pos+buf.length>source.sizeBytes)throw new WorkspaceApiError(500,"server","图片存储校验失败");
      const from=Math.max(0,offset-pos),to=Math.min(buf.length,end-pos);
      if(to>from)parts.push(buf.subarray(from,to));
      pos+=buf.length;
    }
    if(pos!==source.sizeBytes||full.digest("hex")!==source.sha256)throw new WorkspaceApiError(500,"server","图片哈希校验失败");
    const bytes=Buffer.concat(parts);if(bytes.length!==end-offset)throw new WorkspaceApiError(500,"server","图片分块校验失败");
    const content={...asset,mimeType:source.mimeType,totalBytes:pos,offset,length:bytes.length,sha256:source.sha256,
      chunkSha256:createHash("sha256").update(bytes).digest("hex"),nextOffset:end<pos?end:null,base64:bytes.toString("base64")};
    // Only a complete image is marked image content. Partial bytes are never
    // presented as a decodable picture. For each chunk, metadata+base64 are text/structured.
    const inline=offset===0&&content.nextOffset===null ? {type:"image" as const,mimeType:content.mimeType,data:content.base64}:undefined;
    return asMcpResult({data:content},inline);
  } finally {source.stream.destroy();}
}
export async function runUiMcpTool(grants:PersonalAgentGrantService,grant:PersonalAgentGrant,
  assets:AssetService,mode:UiMode,name:string,args:Record<string,unknown>,weather?:AgentWeatherServiceLike) {
  if(Buffer.byteLength(JSON.stringify(args),"utf8")>(UI_UPLOAD_ACTIONS.has(name)?IMAGE_WRITE_REQUEST_LIMIT:NORMAL_UI_REQUEST_LIMIT))
    return asMcpResult({error:{code:"validation",message:"操作参数超过安全大小限制"}});
  if(name==="getWardrobeImage") {
    try{return await imageChunk(grants,grant,assets,args);}
    catch(error){return asMcpResult(uiErrorResult(error).body);}
  }
  const result=await executeUiAction(grants,grant,mode,name,args,weather,assets);
  return asMcpResult(result.body,undefined,result.status===200&&writeNames.has(name));
}
