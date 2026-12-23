CREATE TABLE IF NOT EXISTS personal_agent_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client text NOT NULL,
  label text NOT NULL,
  token_hash text NOT NULL,
  scopes text[] NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS personal_agent_grants_token_unique ON personal_agent_grants(token_hash);
CREATE INDEX IF NOT EXISTS personal_agent_grants_user_created_idx ON personal_agent_grants(user_id, created_at);
