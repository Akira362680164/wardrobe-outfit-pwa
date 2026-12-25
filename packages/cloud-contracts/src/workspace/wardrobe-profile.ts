import { z } from "zod";

export const WardrobePreferenceProfileType = "wardrobe_preferences" as const;

export const WardrobePreferenceProfileSchema = z
  .object({
    workdayDefaultScene: z.string().trim().min(1).max(60).optional(),
    restDayDefaultScene: z.string().trim().min(1).max(60).optional(),
    thermalBias: z.enum(["cold_sensitive", "normal", "heat_sensitive"]).optional(),
    styleNotes: z.string().trim().max(1000).optional(),
    fitAndComfortNotes: z.string().trim().max(1000).optional(),
    avoidNotes: z.string().trim().max(1000).optional(),
    preferredScenes: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  })
  .strict();

export const WardrobePreferenceProfilePatchSchema = z
  .object({
    workdayDefaultScene: z.string().trim().min(1).max(60).nullable().optional(),
    restDayDefaultScene: z.string().trim().min(1).max(60).nullable().optional(),
    thermalBias: z.enum(["cold_sensitive", "normal", "heat_sensitive"]).nullable().optional(),
    styleNotes: z.string().trim().max(1000).nullable().optional(),
    fitAndComfortNotes: z.string().trim().max(1000).nullable().optional(),
    avoidNotes: z.string().trim().max(1000).nullable().optional(),
    preferredScenes: z.array(z.string().trim().min(1).max(40)).max(12).nullable().optional(),
  })
  .strict();

export type WardrobePreferenceProfile = z.infer<typeof WardrobePreferenceProfileSchema>;
export type WardrobePreferenceProfilePatch = z.infer<typeof WardrobePreferenceProfilePatchSchema>;
