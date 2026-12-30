import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AssetApiError, type AssetService } from "../assets/service.js";
import { WorkspaceApiError } from "../workspace/errors.js";
import { WorkspaceQueryService } from "../workspace/query-service.js";
import { WorkspaceCommandService } from "../workspace/command-service.js";
import { PersonalAgentGrantService, type PersonalAgentGrant } from "./grants.js";
import { readUiAction, visibleUiAsset, projectPlan, uiRelations } from "./ui-read.js";
import { writeUiAction, UI_WRITE_ACTIONS, UI_WRITE_ARGS } from "./ui-write.js";
import { UiIdReuseError } from "./ui-transaction.js";
import { type AgentWeatherServiceLike, WEATHER_READ_ARGS, WEATHER_WRITE_ARGS, unavailableAgentForecasts } from "./ui-weather.js";
import { LocationMutationConflictError } from "../weather/location-service.js";
import { QWeatherProviderError } from "../weather/qweather-provider.js";
import { DEFAULT_RELEASE_INFO, getRuntimeGitCommit, getRuntimeReleaseVersion } from "../release-info.js";

import { prepareUiImage, stageUiImage, type StagedUiImage, UI_UPLOAD_ACTIONS, NORMAL_UI_REQUEST_LIMIT, IMAGE_WRITE_REQUEST_LIMIT } from "./ui-image-write.js";

const writeActions = new Set<string>(UI_WRITE_ACTIONS);
export const ALWAYS_IMAGE_WRITE_ACTIONS = new Set(["setPrimaryImage","deleteGarmentImage","appendGarmentImage","updateImageProvenance"]);
export const OPTIONAL_IMAGE_WRITE_ACTIONS = new Set(["createOutfit","updateOutfit","createWishlistItem","updateWishlistItem"]);
export const UI_IMAGE_WRITE_ACTIONS = ALWAYS_IMAGE_WRITE_ACTIONS;
export function hasImagePayload(action:string,args:Record<string,unknown>):boolean {
  if(action==="createOutfit") return args.coverImage !== undefined && args.coverImage !== null;
  if(action==="updateOutfit") return Boolean(args.patch && typeof args.patch === "object" && !Array.isArray(args.patch) && (args.patch as Record<string,unknown>).coverImage !== undefined);
  if(action==="createWishlistItem") return args.image !== undefined && args.image !== null;
  if(action==="updateWishlistItem") return Boolean(args.patch && typeof args.patch === "object" && !Array.isArray(args.patch) && (args.patch as Record<string,unknown>).image !== undefined);
  return ALWAYS_IMAGE_WRITE_ACTIONS.has(action);
}
export const uiMutationIdSchema = z.string().min(1).max(160).regex(/^[A-Za-z0-9._:-]+$/);
export const uiAssetSchema = z.object({ resource:z.enum(["garments","outfits","wishlist"]),
  entityId:z.string().uuid(), assetId:z.string().uuid(), variant:z.enum(["thumbnail","original"]) }).strict();
export type UiMode = "muse" | "dot";
export type UiActionResult = {status: number, body: {data: unknown} | {error:{code:string,message:string,current?:unknown}}};

export async function executeUiAction(grants:PersonalAgentGrantService, grant:PersonalAgentGrant,
  mode:UiMode, action:string, args:Record<string,unknown>, weather?:AgentWeatherServiceLike,assets?:AssetService):Promise<UiActionResult> {
  let stagedImage:StagedUiImage|undefined;
  try {
    const { userId } = grant;
    const max=UI_UPLOAD_ACTIONS.has(action)?IMAGE_WRITE_REQUEST_LIMIT:NORMAL_UI_REQUEST_LIMIT;
    if(Buffer.byteLength(JSON.stringify(args),"utf8")>max)throw new WorkspaceApiError(422,"invalid_request","操作参数超过安全大小限制");
    if(action==="searchWeatherLocations" || action==="listWeatherOverrides" || action==="setWeatherLocation") {
      if(!weather)throw new WorkspaceApiError(503,"server","天气服务暂不可用");
      const required=action==="setWeatherLocation"?["wardrobe:read","wardrobe:write"] as const:["wardrobe:read"] as const;
      if(!await grants.isActive(userId,grant.id,[...required]))throw new WorkspaceApiError(403,"auth","当前授权不包含天气位置所需权限");
      let data:unknown;
      if(action==="searchWeatherLocations") data=await weather.search(userId,WEATHER_READ_ARGS.searchWeatherLocations.parse(args).q);
      else if(action==="listWeatherOverrides") {
        if(!weather.listOverrides)throw new WorkspaceApiError(503,"server","天气覆盖列表查询暂不可用");
        data=await weather.listOverrides(userId,WEATHER_READ_ARGS.listWeatherOverrides.parse(args));
      } else data=await weather.set(grant,WEATHER_WRITE_ARGS.setWeatherLocation.parse(args));
      return {status:200,body:{data}};
    }
    if (!writeActions.has(action)) {
      const data=await grants.uiRead(grant,(db,scopes)=>readUiAction(action,args,{userId,scopes,mode,query:new WorkspaceQueryService(db)}));
      // Close the business read-only transaction before fetching weather:
      // city lookup and cached provider updates use the same shared database.
      if(action==="getToday"&&weather){
        const row=data as {date:string};
        let current:Record<string,unknown>;
        try{current=await weather.today(userId,row.date,args.includeWeatherDetail===true);}
        catch{current={weather:null,weatherStatus:{availabilityReason:"provider_unavailable"},...unavailableAgentForecasts(row.date,undefined,args.includeWeatherDetail===true)};}
        return {status:200,body:{data:{...row,...current}}};
      }
      if(action==="getConnectionStatus" && data && typeof data==="object") {
        const row = data as Record<string, unknown>;
        const scopes = Array.isArray(row.scopes) ? (row.scopes as string[]) : grant.scopes;
        const { uiMcpTools } = await import("./ui-mcp.js");
        const legacyCount = scopes.includes("wardrobe:read") && scopes.includes("wardrobe:write") ? 3 : scopes.includes("wardrobe:read") ? 2 : 0;
        return {
          status: 200,
          body: {
            data: {
              ...row,
              releaseVersion: getRuntimeReleaseVersion(),
              gitCommit: getRuntimeGitCommit(),
              toolCount: uiMcpTools(scopes).length + legacyCount,
              fullToolCount: uiMcpTools(["wardrobe:read", "wardrobe:write", "images:read"]).length + 3,
              minClientVersion: DEFAULT_RELEASE_INFO.minClientVersion,
              skillVersion: DEFAULT_RELEASE_INFO.skillVersion,
            },
          },
        };
      }
      return {status:200,body:{data}};
    }
    const clientId=uiMutationIdSchema.parse(args.clientMutationId);
    const requiresImages=ALWAYS_IMAGE_WRITE_ACTIONS.has(action)||(OPTIONAL_IMAGE_WRITE_ACTIONS.has(action)&&hasImagePayload(action,args));
    if(requiresImages && !grant.scopes.includes("images:read")) throw new WorkspaceApiError(403,"auth","没有图片访问权限");
    const deviceId="agent:"+grant.id;
    let receiptArgs=args;
    if(UI_UPLOAD_ACTIONS.has(action)) {
      // Strictly validate the payload before staging. The receipt hashes the
      // exact image digest and validated fields, not the full base64 string.
      const requiredScopes:Array<"wardrobe:read"|"wardrobe:write"|"images:read">=requiresImages?["wardrobe:read","wardrobe:write","images:read"]:["wardrobe:read","wardrobe:write"];
      if(!await grants.isActive(userId,grant.id,requiredScopes))
        throw new WorkspaceApiError(403,"auth",requiresImages?"没有所需图片写入权限":"授权无效或缺少写入权限");
      const parsed=action==="appendGarmentImage"?UI_WRITE_ARGS.appendGarmentImage.parse(args):
        action==="createWishlistItem"?UI_WRITE_ARGS.createWishlistItem.parse(args):
        action==="updateWishlistItem"?UI_WRITE_ARGS.updateWishlistItem.parse(args):
        action==="updateOutfit"?UI_WRITE_ARGS.updateOutfit.parse(args):
        UI_WRITE_ARGS.createOutfit.parse(args);
      const image=action==="updateOutfit"
        ? ((parsed as z.infer<typeof UI_WRITE_ARGS.updateOutfit>).patch.coverImage ?? undefined)
        : action==="updateWishlistItem"
          ? ((parsed as z.infer<typeof UI_WRITE_ARGS.updateWishlistItem>).patch.image ?? undefined)
          : "image" in parsed?parsed.image:"coverImage" in parsed?parsed.coverImage:undefined;
      if(image) {
        if(!assets)throw new WorkspaceApiError(503,"server","图片存储服务暂不可用");
        const prepared=await prepareUiImage(image);
        const digestMeta={sha256:prepared.digest,mimeType:prepared.mimeType,...(image.provenance?{provenance:image.provenance}:{})};
        if(action==="updateOutfit") {
          const uo=parsed as z.infer<typeof UI_WRITE_ARGS.updateOutfit>;
          receiptArgs={...uo,patch:{...uo.patch,coverImage:digestMeta}};
        } else if(action==="updateWishlistItem") {
          const uw=parsed as z.infer<typeof UI_WRITE_ARGS.updateWishlistItem>;
          receiptArgs={...uw,patch:{...uw.patch,image:digestMeta}};
        } else {
          const key=action==="createOutfit"?"coverImage":"image";
          receiptArgs={...parsed,[key]:digestMeta};
        }
        stagedImage=await stageUiImage(assets,{userId,deviceId,entityType:action==="appendGarmentImage"?"garment":(action==="createWishlistItem"||action==="updateWishlistItem")?"wishlistItem":"outfit",
          fieldName:action==="appendGarmentImage"?"referenceOutfitImage:"+randomUUID():(action==="createWishlistItem"||action==="updateWishlistItem")?"imageDataUrl":"coverImageDataUrl",image:prepared});
      } else receiptArgs=parsed;
    }
    const data=await grants.uiWrite(grant,action,receiptArgs,clientId,(db,scopes,stepId)=>{
      if(requiresImages&&!scopes.includes("images:read")) throw new WorkspaceApiError(403,"auth","没有图片访问权限");
      return writeUiAction(action,args,{userId,mode,scopes,query:new WorkspaceQueryService(db),command:new WorkspaceCommandService(db),stepId,deviceId,stagedImage});
    },requiresImages);
    return {status:200,body:{data}};
  } catch(error) {
    if(error instanceof LocationMutationConflictError)return {status:409,body:{error:{
      code:error.code==="revision_conflict"?"revision_conflict":"mutation_conflict",
      message:error.code==="revision_conflict"?"天气城市设置已变化，请读取 getToday 后重试":"该 clientMutationId 已用于不同天气参数，请更换新 ID 后重试",
      ...(error.serverData===undefined?{}:{current:error.serverData}),
    }}};
    if(error instanceof QWeatherProviderError)return {status:error.code==="rate_limited"?429:503,body:{error:{
      code:error.code==="rate_limited"?"rate_limited":"server",
      message:error.code==="rate_limited"?"天气城市查询过于频繁，请稍后重试":"和风天气服务暂不可用",
    }}};
    let current:unknown;
    if(error instanceof WorkspaceApiError && error.code==="conflict") {
      // Never expose raw domain row/payload/assetRefs in any transport.
      try {
        current=await grants.uiRead(grant,async(db,scopes)=>{
          const ctx={userId:grant.userId,mode,scopes,query:new WorkspaceQueryService(db)} as const;
          if(action==="updateWardrobeProfile") return readUiAction("getWardrobeProfile",{},ctx);
          if(/Garment|PrimaryImage/.test(action)) return readUiAction("getGarment",{id:args.id??args.garmentId},ctx);
          if(/Outfit/.test(action)) return readUiAction("getOutfit",{id:args.id},ctx);
          if(/Wishlist/.test(action)) return readUiAction("getWishlistItem",{id:args.id},ctx);
          if(action==="togglePackingItem"||action==="upsertPackingList"||action==="deletePackingList") return readUiAction("getPackingList",{tripSlug:args.tripSlug},ctx);
          if(action==="updateImageProvenance") {
            const res=args.resource, entityId=args.entityId;
            if(res==="garments") return readUiAction("getGarment",{id:entityId},ctx);
            if(res==="outfits") return readUiAction("getOutfit",{id:entityId},ctx);
            if(res==="wishlist") return readUiAction("getWishlistItem",{id:entityId},ctx);
          }
          if(action==="setDailyRecommendations")return readUiAction("getToday",{date:args.date},ctx);
          const planId=args.planId??args.backupPlanId;
          if(typeof planId==="string"&&z.string().uuid().safeParse(planId).success) {
            const {data:entity}=await ctx.query.detail({userId:grant.userId,resource:"outfit-plans",id:planId});
            return projectPlan(entity,await uiRelations(ctx));
          }
          return undefined;
        });
      } catch { /* no longer readable */ }
    }
    return uiErrorResult(error,current);
  } finally {
    // Consumed sessions no longer contain live temporary rows; on rollback or
    // replay, this only abandons this request's fresh session. Existing bound
    // assets are never removed, even if a response is lost after commit.
    if(stagedImage&&assets)await assets.abandonTemporarySession({userId:grant.userId,sessionId:stagedImage.sessionId}).catch(()=>{});
  }
}
export async function downloadUiAsset(grants:PersonalAgentGrantService,grant:PersonalAgentGrant,
  assets:AssetService,p:z.infer<typeof uiAssetSchema> ) {
  return grants.uiRead(grant,async(db,scopes)=>{
    if(!scopes.includes("images:read")) throw new WorkspaceApiError(403,"auth","没有图片访问权限");
    const {data:entity}=await new WorkspaceQueryService(db).detail({userId:grant.userId,id:p.entityId,resource:p.resource});
    if(!visibleUiAsset(p.resource,entity,p.assetId,p.variant)) throw new WorkspaceApiError(404,"not_found","图片不存在");
    return assets.download({userId:grant.userId,assetId:p.assetId,variant:p.variant});
  });
}
export function uiErrorResult(error:unknown,current?:unknown):UiActionResult {
  if(error instanceof UiIdReuseError) return {status:409,body:{error:{code:"mutation_conflict",message:error.message}}};
  const status=error instanceof z.ZodError?400:error instanceof WorkspaceApiError||error instanceof AssetApiError?error.statusCode:500;
  let code="server";
  if(status===401||status===403) code="not_connected";
  else if(status===404) code="not_found";
  else if(status===429) code="rate_limited";
  else if(status===409) {
    if(error instanceof WorkspaceApiError && (error.code==="mutation_conflict"||error.code==="mutation_in_progress"||error.code==="precondition_failed")) {
      code=error.code;
    } else {
      code="revision_conflict";
    }
  } else if(status===400||status===422) code="validation";
  const message=status>=500?"衣橱服务暂时不可用":error instanceof z.ZodError?"操作参数格式不正确":error instanceof Error?error.message:"请求失败";
  return {status,body:{error:{code,message,...(current===undefined?{}:{current})}}};
}
