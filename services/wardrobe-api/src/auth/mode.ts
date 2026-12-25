export type WardrobeAuthMode = "token-only" | "accounts";

/** Legacy account sessions are opt-in on production and retained for local clients/tests only. */
export function resolveAuthMode(value = process.env.WARDROBE_AUTH_MODE, nodeEnv = process.env.NODE_ENV): WardrobeAuthMode {
  if (value === undefined) return nodeEnv === "production" ? "token-only" : "accounts";
  if (value !== "token-only" && value !== "accounts") throw new Error("Invalid WARDROBE_AUTH_MODE");
  return value;
}
