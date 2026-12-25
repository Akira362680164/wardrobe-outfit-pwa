import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import { personalAgentGrants, personalAgentMutations, users } from "../db/schema.js";
import { WorkspaceApiError } from "../workspace/errors.js";

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Identity = { id: string; userId: string };

function digest(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

// Ids from the public UI may have a prefix or be non-UUID strings. Isolate
// receipts from the old create_garment namespace and from every other grant.
function derivedUuid(parts: string[]): string {
  const bytes = Buffer.from(digest(JSON.stringify(parts)).slice(0, 32), "hex");
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString("hex");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

export class UiIdReuseError extends Error {}

export async function authorizeInTransaction(
  tx: Transaction,
  identity: Identity,
  write: boolean,
  options: { approvedOwnersOnly?: boolean; requireImages?: boolean } = {},
) {
  const q = tx.select({ scopes: personalAgentGrants.scopes })
    .from(personalAgentGrants).innerJoin(users, eq(users.id, personalAgentGrants.userId))
    .where(and(
      eq(personalAgentGrants.id, identity.id),
      eq(users.id, identity.userId),
      isNull(personalAgentGrants.revokedAt),
      isNull(users.disabledAt),
      options.approvedOwnersOnly ? and(eq(personalAgentGrants.client, "personal"), sql`${users.agentOwnerKey} is not null`) : undefined,
    )).limit(1);
  // Lock both account and grant while committing a write, including a replay.
  const [owner] = await (write ? q.for("share") : q);
  if (!owner) throw new WorkspaceApiError(401, "auth", "授权无效或已撤销");
  if (!owner.scopes.includes("wardrobe:read") || (write && !owner.scopes.includes("wardrobe:write"))) {
    throw new WorkspaceApiError(403, "auth", "此授权缺少所需权限");
  }
  if (options.requireImages && !owner.scopes.includes("images:read")) {
    throw new WorkspaceApiError(403, "auth", "没有图片访问权限");
  }
  return owner.scopes;
}

function receiptContainsImage(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const item = (result as { item?: unknown }).item;
  if (!item || typeof item !== "object") return false;
  const rec = item as { images?: unknown; coverImage?: unknown };
  if (Array.isArray(rec.images) && rec.images.length > 0) return true;
  if (rec.coverImage && typeof rec.coverImage === "object") return true;
  return false;
}

export async function runUiMutation(
  db: Database, identity: Identity, action: string, args: Record<string, unknown>, clientId: string,
  apply: (tx: Transaction, scopes: string[], stepId: (step: string) => string) => Promise<unknown>,
  requireImages=false,
  options: { approvedOwnersOnly?: boolean } = {},
) {
  const id = derivedUuid(["wardrobe-ui-v1", "receipt", identity.id, clientId]);
  const key = { grantId: identity.id, clientMutationId: id };
  const requestHash = digest(canonical({ action, args }));
  return db.transaction(async tx => {
    const scopes = await authorizeInTransaction(tx, identity, true, { approvedOwnersOnly: options.approvedOwnersOnly, requireImages });
    // Serialize identical receipt attempts across both unique indexes
    // ((grant_id, client_mutation_id) and mutation_id) before INSERT.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"wardrobe-ui-receipt:" + identity.id + ":" + clientId}))`);
    const inserted = await tx.insert(personalAgentMutations)
      .values({ ...key, mutationId: derivedUuid(["wardrobe-ui-v1","storage",identity.id,clientId]), requestHash })
      .onConflictDoNothing()
      .returning({ id: personalAgentMutations.id });
    const predicate = and(eq(personalAgentMutations.grantId, key.grantId), eq(personalAgentMutations.clientMutationId, id));
    if (!inserted.length) {
      const [receipt] = await tx.select({ hash: personalAgentMutations.requestHash, result: personalAgentMutations.uiResult })
        .from(personalAgentMutations).where(predicate);
      if (!receipt || receipt.hash !== requestHash) throw new UiIdReuseError("同一个操作编号已用于不同内容");
      if (receipt.result == null) throw new WorkspaceApiError(409,"mutation_in_progress","操作尚未完成，请稍后重试",true);
      if (receiptContainsImage(receipt.result) && !scopes.includes("images:read")) {
        throw new WorkspaceApiError(403, "auth", "没有图片访问权限");
      }
      return receipt.result;
    }
    // A UI gesture can read multiple plans before choosing a domain command.
    // Serialize these checks across all UI grants of the same owner. The
    // underlying commands still guard revisions and day uniqueness vs native writes.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"wardrobe-ui-owner:" + identity.userId}))`);
    const result = await apply(tx, scopes, step => derivedUuid(["wardrobe-ui-v1","step",identity.id,clientId,step]));
    if (result == null) throw new Error("No receipt produced");
    await tx.update(personalAgentMutations).set({ uiResult: result }).where(predicate);
    return result;
  });
}
