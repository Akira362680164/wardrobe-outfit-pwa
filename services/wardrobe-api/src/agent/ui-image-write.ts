import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { ImageProvenanceSchema,type WorkspaceAssetMutation } from "@wardrobe/cloud-contracts";
import type { AssetService } from "../assets/service.js";
import { WorkspaceApiError } from "../workspace/errors.js";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_WRITE_REQUEST_LIMIT = 12 * 1024 * 1024;
export const NORMAL_UI_REQUEST_LIMIT = 128 * 1024;
export const UI_UPLOAD_ACTIONS = new Set(["appendGarmentImage", "createOutfit", "updateOutfit", "createWishlistItem"]);
export const agentImageInput = z.object({
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  base64: z.string().min(4).max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
  provenance:ImageProvenanceSchema.optional(),
}).strict();

type ImageInput = z.infer<typeof agentImageInput>;
type PreparedImage = {
  bytes: Buffer;
  digest: string;
  mimeType: ImageInput["mimeType"];
  width: number;
  height: number;
  thumbnail: Buffer;
  thumbnailDigest: string;
  thumbWidth: number;
  thumbHeight: number;
};
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Decode exactly one validated static image, retaining the submitted bytes. */
export async function prepareUiImage(input: ImageInput): Promise<PreparedImage> {
  const bytes = Buffer.from(input.base64, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== input.base64)
    throw new WorkspaceApiError(422, "invalid_request", "图片必须是 8 MiB 以内的有效标准 base64");
  try {
    const image = sharp(bytes, { failOn:"error", limitInputPixels:32_000_000 });
    const metadata = await image.metadata();
    const expected = {"image/jpeg":"jpeg","image/png":"png","image/webp":"webp"}[input.mimeType];
    if (metadata.format !== expected || !metadata.width || !metadata.height ||
        metadata.width > 12000 || metadata.height > 12000 ||
        (metadata.pages ?? 1) !== 1 || metadata.width * metadata.height > 32_000_000)
      throw new Error("invalid image");
    // Preserve the user-approved original byte-for-byte; only the distinct
    // thumbnail is produced by the standard no-crop inside resize.
    const result = await image.rotate().resize({ width:480, height:640, fit:"inside", withoutEnlargement:true })
      .webp({ quality:78 }).toBuffer({ resolveWithObject:true });
    return { bytes, digest:hash(bytes), mimeType:input.mimeType, width:metadata.width,height:metadata.height,
      thumbnail:result.data, thumbnailDigest:hash(result.data), thumbWidth:result.info.width,thumbHeight:result.info.height };
  } catch {
    throw new WorkspaceApiError(422, "invalid_request", "无法验证图片内容，必须是有效的静态 JPEG、PNG 或 WebP");
  }
}
export type StagedUiImage = {
  commandId: string;
  assetId: string;
  sessionId: string;
  mutation: Extract<WorkspaceAssetMutation,{kind:"create_or_replace"}>;
};

/**
 * Stage durable, owner-scoped temporary original and thumbnail BEFORE the UI
 * transaction/receipt. Each attempt has a fresh session/command UUID; the UI
 * receipt deduplicates successful effects, even across transports. A replay/
 * conflict abandons only its own unused attempt; crashes retain recoverable
 * temporary rows for the existing expiry sweep. Never hold a database
 * transaction open while waiting for another pooled connection to upload.
 */
export async function stageUiImage(assets:AssetService,input:{userId:string;deviceId:string;entityType:"garment"|"outfit"|"wishlistItem";fieldName:string;image:PreparedImage}):Promise<StagedUiImage> {
  const { userId,deviceId,entityType,fieldName,image }=input;
  const commandId=randomUUID();
  const session=await assets.createTemporarySession({ userId,deviceId,clientMutationId:commandId,entityType,slots:[
    { fieldName,variant:"original",sha256:image.digest,mimeType:image.mimeType,sizeBytes:image.bytes.length,width:image.width,height:image.height },
    { fieldName,variant:"thumbnail",sha256:image.thumbnailDigest,mimeType:"image/webp",sizeBytes:image.thumbnail.length,width:image.thumbWidth,height:image.thumbHeight },
  ]});
  try {
    const original=session.assets.find(slot=>slot.variant==="original");
    const thumb=session.assets.find(slot=>slot.variant==="thumbnail");
    if(!original||!thumb||session.assets.length!==2)throw new Error("Invalid staging slots");
    await assets.uploadTemporary({userId,sessionId:session.sessionId,assetId:original.assetId,bytes:image.bytes,mimeType:image.mimeType});
    await assets.uploadTemporary({userId,sessionId:session.sessionId,assetId:thumb.assetId,bytes:image.thumbnail,mimeType:"image/webp"});
    return {commandId,assetId:original.assetId,sessionId:session.sessionId,mutation:{kind:"create_or_replace",fieldName,temporaryAssetIds:[original.assetId,thumb.assetId]}};
  }catch(error) {
    await assets.abandonTemporarySession({sessionId:session.sessionId,userId}).catch(()=>{});
    throw error;
  }
}
