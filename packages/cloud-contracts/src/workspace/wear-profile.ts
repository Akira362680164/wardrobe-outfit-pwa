import { z } from "zod";

/**
 * Dynamic wear profile & Phase 2 orthogonal style affinity.
 * Strictly explicit object shapes (no z.record) so ui-mcp jsonSchema()
 * exports deterministic MCP schemas without throwing.
 */
export const SuitabilityLevelSchema = z.enum(["preferred", "possible", "avoid"]);
export const FeatureSupportSchema = z.enum(["confirmed", "partial", "none"]);
export const ProfileSourceSchema = z.enum(["owner", "verified_source", "ai_inferred"]);

export const StyleAxisLevelSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);

export const GarmentStyleAffinitySchema = z
  .object({
    minimal: StyleAxisLevelSchema.optional(),
    classic: StyleAxisLevelSchema.optional(),
    casual: StyleAxisLevelSchema.optional(),
    tailored: StyleAxisLevelSchema.optional(),
    elegant: StyleAxisLevelSchema.optional(),
    sweet_romantic: StyleAxisLevelSchema.optional(),
    street: StyleAxisLevelSchema.optional(),
    vintage: StyleAxisLevelSchema.optional(),
    sporty: StyleAxisLevelSchema.optional(),
    outdoor_tech: StyleAxisLevelSchema.optional(),
  })
  .strict();

export const GarmentWearProfileSchema = z
  .object({
    layerSuitability: z
      .object({
        base: SuitabilityLevelSchema.optional(),
        mid: SuitabilityLevelSchema.optional(),
        outer: SuitabilityLevelSchema.optional(),
        shell: SuitabilityLevelSchema.optional(),
      })
      .strict()
      .optional(),
    sceneSuitability: z
      .object({
        commute: SuitabilityLevelSchema.optional(),
        business: SuitabilityLevelSchema.optional(),
        formal: SuitabilityLevelSchema.optional(),
        casual: SuitabilityLevelSchema.optional(),
        date_dinner: SuitabilityLevelSchema.optional(),
        hiking_outdoor: SuitabilityLevelSchema.optional(),
        sport: SuitabilityLevelSchema.optional(),
        travel: SuitabilityLevelSchema.optional(),
      })
      .strict()
      .optional(),
    functionalFeatures: z
      .object({
        windproof: FeatureSupportSchema.optional(),
        waterproof: FeatureSupportSchema.optional(),
        breathable: FeatureSupportSchema.optional(),
        stretch: FeatureSupportSchema.optional(),
      })
      .strict()
      .optional(),
    styleAffinity: GarmentStyleAffinitySchema.optional(),
    source: ProfileSourceSchema.optional(),
    updatedAt: z.string().datetime().optional(),
  })
  .strict();

export const GarmentWearProfilePatchSchema = z
  .object({
    layerSuitability: z
      .object({
        base: SuitabilityLevelSchema.nullable().optional(),
        mid: SuitabilityLevelSchema.nullable().optional(),
        outer: SuitabilityLevelSchema.nullable().optional(),
        shell: SuitabilityLevelSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    sceneSuitability: z
      .object({
        commute: SuitabilityLevelSchema.nullable().optional(),
        business: SuitabilityLevelSchema.nullable().optional(),
        formal: SuitabilityLevelSchema.nullable().optional(),
        casual: SuitabilityLevelSchema.nullable().optional(),
        date_dinner: SuitabilityLevelSchema.nullable().optional(),
        hiking_outdoor: SuitabilityLevelSchema.nullable().optional(),
        sport: SuitabilityLevelSchema.nullable().optional(),
        travel: SuitabilityLevelSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    functionalFeatures: z
      .object({
        windproof: FeatureSupportSchema.nullable().optional(),
        waterproof: FeatureSupportSchema.nullable().optional(),
        breathable: FeatureSupportSchema.nullable().optional(),
        stretch: FeatureSupportSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    styleAffinity: z
      .object({
        minimal: StyleAxisLevelSchema.nullable().optional(),
        classic: StyleAxisLevelSchema.nullable().optional(),
        casual: StyleAxisLevelSchema.nullable().optional(),
        tailored: StyleAxisLevelSchema.nullable().optional(),
        elegant: StyleAxisLevelSchema.nullable().optional(),
        sweet_romantic: StyleAxisLevelSchema.nullable().optional(),
        street: StyleAxisLevelSchema.nullable().optional(),
        vintage: StyleAxisLevelSchema.nullable().optional(),
        sporty: StyleAxisLevelSchema.nullable().optional(),
        outdoor_tech: StyleAxisLevelSchema.nullable().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    source: ProfileSourceSchema.nullable().optional(),
    updatedAt: z.string().datetime().optional(),
  })
  .strict();

export type SuitabilityLevel = z.infer<typeof SuitabilityLevelSchema>;
export type FeatureSupport = z.infer<typeof FeatureSupportSchema>;
export type ProfileSource = z.infer<typeof ProfileSourceSchema>;
export type StyleAxisLevel = z.infer<typeof StyleAxisLevelSchema>;
export type GarmentStyleAffinity = z.infer<typeof GarmentStyleAffinitySchema>;
export type GarmentWearProfile = z.infer<typeof GarmentWearProfileSchema>;
export type GarmentWearProfilePatch = z.infer<typeof GarmentWearProfilePatchSchema>;
