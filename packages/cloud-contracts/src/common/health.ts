import { z } from "zod";

export const ApiStatusSchema = z.enum(["ok", "degraded"]);

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  serverTime: z.string().datetime(),
});

export const ReadyResponseSchema = z.object({
  status: ApiStatusSchema,
  dependencies: z.object({
    database: z.enum(["ready", "unavailable"]),
    storage: z.enum(["ready", "unavailable"]),
    jwt: z.enum(["ready", "unavailable"]),
    email: z.enum(["ready", "unavailable"]),
    wechat: z.enum(["ready", "unavailable"]).optional(),
    imageCrop: z.enum(["ready", "unavailable"]).optional(),
  }).passthrough(),
  serverTime: z.string().datetime(),
});

export const VersionResponseSchema = z.object({
  name: z.literal("wardrobe-api"),
  version: z.string().min(1),
  releaseVersion: z.string().min(1).nullable().optional(),
  gitCommit: z.string().min(1).nullable(),
  toolCount: z.number().int().positive().optional(),
  minClientVersion: z.string().min(1).optional(),
  skillVersion: z.string().min(1).optional(),
  serverTime: z.string().datetime(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;
export type VersionResponse = z.infer<typeof VersionResponseSchema>;
