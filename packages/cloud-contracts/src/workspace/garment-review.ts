import { z } from "zod";

/** A genuine wardrobe-relevant uncertainty, never a checklist of all optional metadata. */
export const GarmentReviewFieldSchema = z.enum(["category","subcategory","colors","seasons","styles","temperatureRange","material","name","legacy"]);
export const GarmentReviewStatusSchema = z.enum(["pending","confirmed","corrected","skipped"]);
/** User-visible estimates are optional AI estimates, never a guarantee. */
export const GarmentReviewCandidateSchema=z.object({
  value:z.string().trim().min(1).max(200),
  reason:z.string().trim().min(1).max(500).optional(),
  confidence:z.number().finite().min(0).max(1).optional(),
}).strict();
const GarmentReviewCandidatesSchema=z.array(GarmentReviewCandidateSchema).max(8)
  .refine(c=>new Set(c.map(i=>i.value)).size===c.length,{message:"候选值不能重复"});
export const GarmentReviewIssueSchema = z.object({
  field:GarmentReviewFieldSchema,
  reason:z.string().trim().min(1).max(500),
  prompt:z.string().trim().min(1).max(120).optional(),
  aiJudgment:z.string().trim().min(1).max(500).optional(),
  candidates:z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  candidateDetails:GarmentReviewCandidatesSchema.optional(),
  aiConfidence:z.number().finite().min(0).max(1).optional(),
  ownerNote:z.string().trim().max(500).optional(),
  status:GarmentReviewStatusSchema.default("pending"),
}).strict();
export const GarmentReviewIssuesSchema = z.array(GarmentReviewIssueSchema).max(9)
  .refine(issues=>new Set(issues.map(i=>i.field)).size===issues.length,{message:"同一字段只能有一项待核对记录"});
export type GarmentReviewIssue = z.infer<typeof GarmentReviewIssueSchema>;
