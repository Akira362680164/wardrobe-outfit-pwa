-- The CLI provisioned owner key is not a login identity.
ALTER TABLE "users" ADD COLUMN "agent_owner_key" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "users_agent_owner_key_unique" ON "users" ("agent_owner_key");
--> statement-breakpoint
-- Legacy grants stay readable by legacy tooling; the private mode only accepts
-- this single active, platform-independent grant per manually approved owner.
CREATE UNIQUE INDEX "personal_agent_grants_active_personal_unique"
ON "personal_agent_grants" ("user_id") WHERE client = 'personal' AND revoked_at IS NULL;
