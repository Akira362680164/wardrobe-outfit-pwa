-- A user-confirmed city selected by an AI assistant is not a device GPS fix.
ALTER TABLE "location_date_overrides" DROP CONSTRAINT "location_date_overrides_location_all_or_none";
--> statement-breakpoint
ALTER TABLE "location_date_overrides" ADD CONSTRAINT "location_date_overrides_location_all_or_none" CHECK ((location_id IS NULL AND display_name IS NULL AND timezone IS NULL AND centroid_latitude IS NULL AND centroid_longitude IS NULL AND effective_from IS NULL AND effective_through IS NULL AND source IS NULL AND confirmed_at IS NULL) OR (location_id IS NOT NULL AND display_name IS NOT NULL AND timezone IS NOT NULL AND effective_from IS NOT NULL AND effective_through IS NOT NULL AND source IN ('device_location','manual_city') AND confirmed_at IS NOT NULL));
