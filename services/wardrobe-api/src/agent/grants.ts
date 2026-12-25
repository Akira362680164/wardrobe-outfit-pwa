import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, isNotNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { personalAgentGrants, personalAgentMutations, users } from "../db/schema.js";
import type * as schema from "../db/schema.js";
import { runUiMutation, authorizeInTransaction } from "./ui-transaction.js";
import { getDb } from "../db/client.js";
import { generateOpaqueToken, hashToken } from "../security/token-hash.js";

export type AgentClient = "muse" | "dot" | "personal";
export type AgentScope = "wardrobe:read" | "wardrobe:write" | "images:read";
export type PersonalAgentGrant = {
  id: string;
  userId: string;
  client: string;
  label: string;
  scopes: string[];
};

export class PersonalAgentGrantService {
  constructor(
    private readonly injectedDb?: NodePgDatabase<typeof schema>,
    private readonly options: { approvedOwnersOnly?: boolean } = {},
  ) {}

  async create(input: { userId: string; client: AgentClient; label: string; scopes: AgentScope[] }) {
    const token = `wdr_${input.client}_${generateOpaqueToken(32)}`;
    const id = randomUUID();
    const [row] = await this.db().insert(personalAgentGrants).values({
      id, userId: input.userId, client: input.client, label: input.label,
      tokenHash: hashToken(token), scopes: input.scopes,
    }).returning({ id: personalAgentGrants.id, client: personalAgentGrants.client, label: personalAgentGrants.label, scopes: personalAgentGrants.scopes, createdAt: personalAgentGrants.createdAt });
    return { grant: row, accessToken: token };
  }

  async list(userId: string) {
    return this.db().select({
      id: personalAgentGrants.id, client: personalAgentGrants.client,
      label: personalAgentGrants.label, scopes: personalAgentGrants.scopes,
      createdAt: personalAgentGrants.createdAt, revokedAt: personalAgentGrants.revokedAt,
      lastUsedAt: personalAgentGrants.lastUsedAt,
    }).from(personalAgentGrants).where(eq(personalAgentGrants.userId, userId)).orderBy(desc(personalAgentGrants.createdAt));
  }

  async revoke(userId: string, id: string) {
    const rows = await this.db().update(personalAgentGrants).set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(personalAgentGrants.id, id), eq(personalAgentGrants.userId, userId), isNull(personalAgentGrants.revokedAt)))
      .returning({ id: personalAgentGrants.id });
    return rows.length > 0;
  }

  async authenticate(authorization: string | undefined): Promise<PersonalAgentGrant | null> {
    const match = typeof authorization === "string" ? /^Bearer (wdr_(muse|dot|personal)_[A-Za-z0-9_-]{30,256})$/.exec(authorization) : null;
    if (!match || (this.options.approvedOwnersOnly && match[2] !== "personal")) return null;
    const [row] = await this.db().select({
      id: personalAgentGrants.id, userId: personalAgentGrants.userId,
      client: personalAgentGrants.client, label: personalAgentGrants.label,
      scopes: personalAgentGrants.scopes,
    }).from(personalAgentGrants).innerJoin(users, eq(users.id, personalAgentGrants.userId)).where(and(
      eq(personalAgentGrants.tokenHash, hashToken(match[1])),
      eq(personalAgentGrants.client, match[2]!),
      isNull(personalAgentGrants.revokedAt),
      isNull(users.disabledAt),
      this.options.approvedOwnersOnly ? isNotNull(users.agentOwnerKey) : undefined,
    )).limit(1);
    if (!row) return null;
    void this.db().update(personalAgentGrants).set({ lastUsedAt: new Date() }).where(eq(personalAgentGrants.id, row.id)).catch(() => {});
    return row;
  }

  async isActive(userId: string, grantId: string, scopes: AgentScope[] = []): Promise<boolean> {
    const [row] = await this.db().select({ scopes: personalAgentGrants.scopes })
      .from(personalAgentGrants)
      .innerJoin(users, eq(users.id, personalAgentGrants.userId))
      .where(and(
        eq(personalAgentGrants.id, grantId),
        eq(personalAgentGrants.userId, userId),
        isNull(personalAgentGrants.revokedAt),
        isNull(users.disabledAt),
        this.options.approvedOwnersOnly ? and(isNotNull(users.agentOwnerKey), eq(personalAgentGrants.client, "personal")) : undefined,
      )).limit(1);
    return Boolean(row && scopes.every((scope) => row.scopes.includes(scope)));
  }

  async recordMutation(input: { grantId: string; clientMutationId: string; mutationId: string; requestHash: string }): Promise<boolean> {
    await this.db().insert(personalAgentMutations).values(input).onConflictDoNothing({
      target: [personalAgentMutations.grantId, personalAgentMutations.clientMutationId],
    });
    const [row] = await this.db().select({ requestHash: personalAgentMutations.requestHash })
      .from(personalAgentMutations)
      .where(and(
        eq(personalAgentMutations.grantId, input.grantId),
        eq(personalAgentMutations.clientMutationId, input.clientMutationId),
      )).limit(1);
    return row?.requestHash === input.requestHash;
  }

  async getMutation(grantId: string, clientMutationId: string): Promise<{ mutationId: string; requestHash: string } | null> {
    const [row] = await this.db().select({
      mutationId: personalAgentMutations.mutationId,
      requestHash: personalAgentMutations.requestHash,
    }).from(personalAgentMutations)
      .where(and(
        eq(personalAgentMutations.grantId, grantId),
        eq(personalAgentMutations.clientMutationId, clientMutationId),
      )).limit(1);
    return row ?? null;
  }

  get approvedOwnersOnly(): boolean {
    return this.options.approvedOwnersOnly === true;
  }

  async authorizeTransaction<T>(
    identity: Pick<PersonalAgentGrant, "id" | "userId">,
    write: boolean,
    fn: (tx: NodePgDatabase<typeof schema>, scopes: string[]) => Promise<T>,
    requireImages = false,
  ) {
    return this.db().transaction(async tx =>
      fn(tx, await authorizeInTransaction(tx, identity, write, {
        approvedOwnersOnly: this.options.approvedOwnersOnly === true,
        requireImages,
      })));
  }

  async uiRead<T>(identity: Pick<PersonalAgentGrant, "id" | "userId">,
    read: (db: NodePgDatabase<typeof schema>, scopes: string[]) => Promise<T>) {
    return this.db().transaction(async tx => read(tx, await authorizeInTransaction(tx, identity, false, {
      approvedOwnersOnly: this.options.approvedOwnersOnly === true,
    })), { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async uiWrite(identity: PersonalAgentGrant, action: string, args: Record<string, unknown>, clientId: string,
    apply: Parameters<typeof runUiMutation>[5], requireImages = false) {
    return runUiMutation(this.db(), identity, action, args, clientId, apply, requireImages, {
      approvedOwnersOnly: this.options.approvedOwnersOnly === true,
    });
  }

  private db(): NodePgDatabase<typeof schema> { return this.injectedDb ?? getDb(); }
}
