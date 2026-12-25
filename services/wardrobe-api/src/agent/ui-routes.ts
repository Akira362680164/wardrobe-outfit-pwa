import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { type AssetService } from "../assets/service.js";
import { WorkspaceApiError } from "../workspace/errors.js";
import type { PersonalAgentGrantService } from "./grants.js";
import { executeUiAction, downloadUiAsset, uiErrorResult, uiAssetSchema } from "./ui-service.js";
import { IMAGE_WRITE_REQUEST_LIMIT } from "./ui-image-write.js";
import type { AgentWeatherServiceLike } from "./ui-weather.js";

const envelope=z.object({action:z.string().min(1).max(64),args:z.record(z.unknown()).default({}),actionCallId:z.string().min(1).max(160).optional()}).strict();
async function authenticate(authorization:string|undefined,grants:PersonalAgentGrantService) {
  const identity=await grants.authenticate(authorization);
  if(!identity) throw new WorkspaceApiError(401,"auth","授权无效或已撤销");
  return identity;
}
function sendError(reply:FastifyReply,error:unknown) {
  const result=uiErrorResult(error);
  return reply.code(result.status).send(result.body);
}
export function registerUiRoutes(app:FastifyInstance,grants:PersonalAgentGrantService,assets:AssetService,weather?:AgentWeatherServiceLike) {
  app.post("/api/agent/ui/actions",{bodyLimit:IMAGE_WRITE_REQUEST_LIMIT},async(request,reply)=>{
    reply.header("Cache-Control","private, no-store");
    const mode=request.headers["x-wardrobe-ui-mode"]==="dot"?"dot":"muse";
    try {
      const grant=await authenticate(request.headers.authorization,grants);
      const {action,args}=envelope.parse(request.body);
      const result=await executeUiAction(grants,grant,mode,action,args,weather,assets);
      return reply.code(result.status).send(result.body);
    } catch(error) {return sendError(reply,error);}
  });
  app.get("/api/agent/ui/assets/:resource/:entityId/:assetId/:variant",async(request,reply)=>{
    reply.header("Cache-Control","private, no-store").header("X-Content-Type-Options","nosniff");
    try {
      const grant=await authenticate(request.headers.authorization,grants);
      const content=await downloadUiAsset(grants,grant,assets,uiAssetSchema.parse(request.params));
      return reply.type(content.mimeType).header("Content-Length",content.sizeBytes).send(content.stream);
    } catch(error){return sendError(reply,error);}
  });
}
