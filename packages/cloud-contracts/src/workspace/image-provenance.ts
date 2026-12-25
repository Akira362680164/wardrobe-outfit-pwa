import { z } from "zod";

// Provenance is an evidence claim accompanying actual user-authorized bytes.
// The server validates structure, not the truth of a retailer's page. No
// network requests, signed/private URLs, guesses, or source URLs as image data.
const publicUrl=z.string().trim().max(2048).regex(/^https:\/\/[^\s]+$/i).refine(v=>{
  try{
    const u=new URL(v);
    return u.protocol==="https:"&&u.hostname.includes(".")&&!u.username&&!u.password&&
      ![...u.searchParams.keys()].some(k=>/token|signature|password|session|credential|api[_-]?key|authorization/i.test(k))&&
      !/token|signature|password|session|credential|authorization/i.test(u.hash);
  }catch{return false;}
});
const note=z.string().trim().min(1).max(500);
const checkedOn=z.string().date().optional();
export const ImageProvenanceSchema=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("official_product"),sourceUrl:publicUrl,note:note.optional(),checkedOn}).strict(),
  z.object({kind:z.literal("verified_retail"),sourceUrl:publicUrl,note:note.optional(),checkedOn}).strict(),
  z.object({kind:z.literal("owner_photo"),note:note.optional(),checkedOn}).strict(),
  z.object({kind:z.literal("ai_reconstruction"),note,sourceUrl:publicUrl.optional(),checkedOn}).strict(),
  z.object({kind:z.literal("ai_generated_outfit"),note,checkedOn}).strict(),
]);
export type ImageProvenance=z.infer<typeof ImageProvenanceSchema>;
