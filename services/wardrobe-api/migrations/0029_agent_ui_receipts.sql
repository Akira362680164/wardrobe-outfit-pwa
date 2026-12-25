-- Existing raw agent mutations keep NULL; UI mutations store their committed reply for exact replay.
ALTER TABLE "personal_agent_mutations" ADD COLUMN "ui_result" jsonb;
