-- Exact calendar-day overrides are separate from the legacy one-current
-- today+tomorrow row. An older application can be rolled back safely without
-- interpreting or modifying these new date-scoped settings.
CREATE TABLE "weather_exact_date_overrides" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "target_date" date NOT NULL,
  "location_id" text,
  "display_name" text,
  "timezone" text,
  "centroid_latitude" double precision,
  "centroid_longitude" double precision,
  "revision" integer NOT NULL,
  "client_mutation_id" uuid NOT NULL,
  "mutation_fingerprint" text NOT NULL,
  "is_current" boolean DEFAULT true NOT NULL,
  "superseded_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "weather_exact_date_revision_positive" CHECK (revision > 0),
  CONSTRAINT "weather_exact_date_location_all_or_none" CHECK ((location_id IS NULL AND display_name IS NULL AND timezone IS NULL AND centroid_latitude IS NULL AND centroid_longitude IS NULL) OR (location_id IS NOT NULL AND display_name IS NOT NULL AND timezone IS NOT NULL)),
  CONSTRAINT "weather_exact_date_latitude_range" CHECK (centroid_latitude IS NULL OR centroid_latitude BETWEEN -90 AND 90),
  CONSTRAINT "weather_exact_date_longitude_range" CHECK (centroid_longitude IS NULL OR centroid_longitude BETWEEN -180 AND 180),
  CONSTRAINT "weather_exact_date_fingerprint" CHECK (mutation_fingerprint ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "weather_exact_date_current_state" CHECK ((is_current AND superseded_at IS NULL) OR (NOT is_current AND superseded_at IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "weather_exact_date_owner_date_revision" ON "weather_exact_date_overrides" ("user_id","target_date","revision");
--> statement-breakpoint
CREATE UNIQUE INDEX "weather_exact_date_owner_mutation" ON "weather_exact_date_overrides" ("user_id","client_mutation_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "weather_exact_date_one_current" ON "weather_exact_date_overrides" ("user_id","target_date") WHERE "is_current" = true;
