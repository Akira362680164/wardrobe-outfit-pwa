import { and, eq, isNotNull, isNull, desc } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import type * as schema from "../db/schema.js";
import { accountSecurityEvents, personalAgentGrants, users } from "../db/schema.js";
import { getDb } from "../db/client.js";
import { PersonalAgentGrantService, type AgentScope } from "./grants.js";

type Db = NodePgDatabase<typeof schema>;
const key = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).refine(value => !value.startsWith("wdr_"));
const idSchema = z.string().uuid();
const scope = z.enum(["wardrobe:read", "wardrobe:write", "images:read"]);
const approveSchema = z.object({
  ownerKey: key,
  scopes: z.array(scope).min(1).max(3).refine(s => s.includes("wardrobe:read") && new Set(s).size === s.length),
}).strict();
const ownerResult = { id: users.id, key: users.agentOwnerKey, createdAt: users.createdAt, disabledAt: users.disabledAt };
const grantResult = {
  id: personalAgentGrants.id, client: personalAgentGrants.client, label: personalAgentGrants.label,
  scopes: personalAgentGrants.scopes, createdAt: personalAgentGrants.createdAt,
  lastUsedAt: personalAgentGrants.lastUsedAt, revokedAt: personalAgentGrants.revokedAt,
};

export class OwnerAdminError extends Error {
  constructor(public readonly code: "owner_not_found" | "owner_disabled" | "grant_exists" | "grant_not_active" | "invalid_request") {
    super(code);
  }
}
type ApproveInput = z.infer<typeof approveSchema>;

/** Deliberately not registered as HTTP or MCP endpoints. DB access is SSH/operator only. */
export class AgentOwnerAdmin {
  constructor(private readonly db: Db = getDb()) {}

  async approve(input: ApproveInput) {
    const parsed = approveSchema.safeParse(input);
    if (!parsed.success) throw new OwnerAdminError("invalid_request");
    const { ownerKey, scopes } = parsed.data;
    const client = "personal", label = "personal";
    return this.db.transaction(async tx => {
      // Stable owner key plus a row lock makes duplicate approvals safe, including
      // the first registration from multiple concurrent operators.
      const inserted = await tx.insert(users).values({ agentOwnerKey: ownerKey })
        .onConflictDoNothing({ target: users.agentOwnerKey }).returning({ id: users.id });
      const [owner] = await tx.select(ownerResult).from(users).where(eq(users.agentOwnerKey, ownerKey)).for("update");
      if (!owner) throw new OwnerAdminError("owner_not_found");
      if (owner.disabledAt) throw new OwnerAdminError("owner_disabled");
      const [existing] = await tx.select({ id: personalAgentGrants.id }).from(personalAgentGrants)
        .where(and(eq(personalAgentGrants.userId, owner.id), eq(personalAgentGrants.client, client),
          isNull(personalAgentGrants.revokedAt))).limit(1);
      if (existing) throw new OwnerAdminError("grant_exists");
      if (inserted.length) await this.audit(tx, owner.id, "owner_created", {});
      const created = await new PersonalAgentGrantService(tx).create({ userId: owner.id, client, label, scopes });
      await this.audit(tx, owner.id, "grant_approved", { grantId: created.grant.id, client, label, scopes });
      return { owner, ...created };
    });
  }

  async list(ownerKey?: string) {
    if (ownerKey !== undefined && !key.safeParse(ownerKey).success) throw new OwnerAdminError("invalid_request");
    const rows = await this.db.select(ownerResult).from(users)
      .where(ownerKey === undefined ? isNotNull(users.agentOwnerKey) : eq(users.agentOwnerKey, ownerKey))
      .orderBy(desc(users.createdAt));
    return { owners: await Promise.all(rows.map(async owner => ({
      ...owner, grants: await this.db.select(grantResult).from(personalAgentGrants)
        .where(and(eq(personalAgentGrants.userId, owner.id),eq(personalAgentGrants.client, "personal"))).orderBy(desc(personalAgentGrants.createdAt)),
    }))) };
  }

  async revoke(ownerKey: string, grantId: string) {
    return this.change(ownerKey, grantId, false);
  }

  async rotate(ownerKey: string, grantId: string) {
    return this.change(ownerKey, grantId, true);
  }

  private async change(ownerKey: string, grantId: string, rotate: boolean) {
    if (!key.safeParse(ownerKey).success || !idSchema.safeParse(grantId).success) throw new OwnerAdminError("invalid_request");
    return this.db.transaction(async tx => {
      const [owner] = await tx.select(ownerResult).from(users).where(eq(users.agentOwnerKey, ownerKey)).for("update");
      if (!owner) throw new OwnerAdminError("owner_not_found");
      if (rotate && owner.disabledAt) throw new OwnerAdminError("owner_disabled");
      const [old] = await tx.select(grantResult).from(personalAgentGrants)
        .where(and(eq(personalAgentGrants.userId, owner.id), eq(personalAgentGrants.id, grantId),
          eq(personalAgentGrants.client, "personal"), isNull(personalAgentGrants.revokedAt))).for("update");
      if (!old) throw new OwnerAdminError("grant_not_active");
      const grants = new PersonalAgentGrantService(tx);
      if (!await grants.revoke(owner.id, grantId)) throw new OwnerAdminError("grant_not_active");
      if (!rotate) {
        await this.audit(tx, owner.id, "grant_revoked", { grantId, client: old.client, label: old.label });
        return { owner, status: "revoked" as const, grantId };
      }
      const checked = approveSchema.safeParse({ ownerKey, scopes: old.scopes });
      if (!checked.success) throw new OwnerAdminError("invalid_request");
      const replacement = await grants.create({ userId: owner.id, client: "personal", label: old.label, scopes: checked.data.scopes as AgentScope[] });
      await this.audit(tx, owner.id, "grant_rotated", { oldGrantId: grantId, grantId: replacement.grant.id, client: old.client, label: old.label, scopes: old.scopes });
      return { owner, ...replacement, oldGrantId: grantId };
    });
  }

  private async audit(db: Db, userId: string, event: string, details: Record<string, unknown>) {
    await db.insert(accountSecurityEvents).values({ userId, eventType: "agent_admin." + event,
      metadata: { source: "server-cli", ...details }, redacted: true });
  }
}
