CREATE TABLE IF NOT EXISTS personal_agent_mutations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES personal_agent_grants(id) ON DELETE CASCADE,
  client_mutation_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS personal_agent_mutations_grant_client_unique
  ON personal_agent_mutations(grant_id, client_mutation_id);
CREATE UNIQUE INDEX IF NOT EXISTS personal_agent_mutations_mutation_unique
  ON personal_agent_mutations(mutation_id);
