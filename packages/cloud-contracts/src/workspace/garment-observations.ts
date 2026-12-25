import { z } from "zod";
import { LayoutLayerRoleSchema } from "./layout-members.js";

export const ObservationSourceSchema = z.enum([
  "owner",
  "actual_wear",
  "verified_source",
  "ai_inferred",
]);
export const ObservationTopicSchema = z.enum([
  "comfort",
  "fit",
  "condition",
  "styling",
  "layering",
  "care",
  "other",
]);
export const ObservationSentimentSchema = z.enum(["positive", "neutral", "negative"]);

export const ObservationContextSchema = z
  .object({
    date: z.string().date().optional(),
    scene: z.string().trim().min(1).max(60).optional(),
    planId: z.string().uuid().optional(),
    outfitId: z.string().uuid().optional(),
    layerRole: LayoutLayerRoleSchema.optional(),
  })
  .strict();

export const GarmentObservationSchema = z
  .object({
    id: z.string().uuid(),
    recordedAt: z.string().datetime(),
    observedAt: z.string().date().optional(),
    source: ObservationSourceSchema,
    topic: ObservationTopicSchema.optional(),
    sentiment: ObservationSentimentSchema.optional(),
    context: ObservationContextSchema.optional(),
    note: z.string().trim().min(1).max(500),
    resolvedAt: z.string().datetime().optional(),
    resolvedNote: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const GarmentObservationInputSchema = z
  .object({
    observedAt: z.string().date().optional(),
    source: ObservationSourceSchema,
    topic: ObservationTopicSchema.optional(),
    sentiment: ObservationSentimentSchema.optional(),
    context: ObservationContextSchema.optional(),
    note: z.string().trim().min(1).max(500),
  })
  .strict();

export const GarmentObservationHighlightSchema = z
  .object({
    id: z.string().uuid(),
    recordedAt: z.string().datetime(),
    observedAt: z.string().date().optional(),
    source: ObservationSourceSchema,
    topic: ObservationTopicSchema.optional(),
    sentiment: ObservationSentimentSchema.optional(),
    scene: z.string().trim().min(1).max(60).optional(),
    note: z.string().trim().min(1).max(500),
  })
  .strict();

export const MAX_OBSERVATIONS_PER_GARMENT = 80;
export const MAX_OBSERVATION_HIGHLIGHTS = 5;

export type ObservationSource = z.infer<typeof ObservationSourceSchema>;
export type ObservationTopic = z.infer<typeof ObservationTopicSchema>;
export type ObservationSentiment = z.infer<typeof ObservationSentimentSchema>;
export type ObservationContext = z.infer<typeof ObservationContextSchema>;
export type GarmentObservation = z.infer<typeof GarmentObservationSchema>;
export type GarmentObservationInput = z.infer<typeof GarmentObservationInputSchema>;
export type GarmentObservationHighlight = z.infer<typeof GarmentObservationHighlightSchema>;
