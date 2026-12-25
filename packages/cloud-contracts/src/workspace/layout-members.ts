import { z } from "zod";

export const LayoutLayerRoleSchema = z.enum(["shell", "outer", "mid", "base"]);
export const LayoutBodyZoneSchema = z.enum([
  "head",
  "upper",
  "one_piece",
  "lower",
  "feet",
  "bag",
  "ear",
  "neck",
  "wrist",
  "waist",
  "chest",
  "other",
]);

export const OutfitLayoutMemberSchema = z
  .object({
    garmentId: z.string().uuid(),
    layerRole: LayoutLayerRoleSchema.optional(),
    layerOrder: z.number().int().min(0).max(9).optional(),
    bodyZone: LayoutBodyZoneSchema.optional(),
  })
  .strict();

export const OutfitLayoutMembersSchema = z
  .array(OutfitLayoutMemberSchema)
  .max(50)
  .refine(
    (list) => new Set(list.map((m) => m.garmentId)).size === list.length,
    "layoutMembers 中的 garmentId 不可重复",
  );

export const ImageForegroundBoxSchema = z
  .object({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    w: z.number().finite().gt(0).max(1),
    h: z.number().finite().gt(0).max(1),
    fillRatio: z.number().finite().gt(0).max(1).optional(),
  })
  .strict();

export type LayoutLayerRole = z.infer<typeof LayoutLayerRoleSchema>;
export type LayoutBodyZone = z.infer<typeof LayoutBodyZoneSchema>;
export type OutfitLayoutMember = z.infer<typeof OutfitLayoutMemberSchema>;
export type OutfitLayoutMembers = z.infer<typeof OutfitLayoutMembersSchema>;
export type ImageForegroundBox = z.infer<typeof ImageForegroundBoxSchema>;
