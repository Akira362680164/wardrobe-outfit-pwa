# Exact date weather city authority

The existing 39 native tools remain. Use `setWeatherLocation` for a precise
calendar date, not the legacy multi-day override.

1. Resolve the requested owner date (Asia/Shanghai wardrobe date) explicitly
   to YYYY-MM-DD. Read `getToday({date})`. Its
   `weatherLocationSettings.dateOverrides` includes all three current
   authority dates plus that requested date, deduplicated. Each row is
   `{date, location:{locationId,displayName,timezone}|null,revision,updatedAt}`.
   A never-set row is revision 0, updatedAt null. A cleared row has a real
   incremented revision and location null.
2. Resolve the owner-confirmed city via existing searchWeatherLocations if
   needed. Set only the intended date:
   `setWeatherLocation({kind:"date_override",date:"YYYY-MM-DD",locationId,
   expectedRevision,clientMutationId})`.
   The date must be a real calendar date and cannot be omitted; there is no
   new arbitrary horizon restriction. Use that day's revision, not the old
   overrideRevision or another day's revision. The stable UUID must be new
   for each distinct intended action; retries preserve exactly the same
   entire input. A successful receipt is
   `{kind:"date_override",date,location,revision,updatedAt}`.
3. Verify authority by rereading getToday(date), and refresh the normal
   weather projection for affected date plus authority-today forecastDays.
   Weather location writes do not bump business syncVersion. Existing
   weather/AQI cache keys, data and TTLs remain untouched.
4. To clear exactly one day set that same date with locationId null and its
   current revision. Does not alter the other days or legacy settings.
   Day selection precedence: explicit date_override > valid confirmed travel
   > legacy temporary override > home city > configured default.
   The Agent weather DTO identifies applied override as locationSource
   "date_override"; the internal core recommendation retains compatible
   "temporary_override" enum when resolving an exact-date city, preventing
   old stored recommendation snapshot parse failures.
5. Legacy kinds home_city and temporary_override remain intact. Legacy
   temporary_override means both current wardrobe date AND tomorrow and is
   only appropriate when the user explicitly wants that two-day range. It
   still sits below travel. Neither legacy kind accepts a date parameter.
   Never quietly change existing legacy override or home city when the user
   asks for one date.

## Migration / rollback
New isolated table weather_exact_date_overrides via 0032, owner FK with
cascade on owner deletion, per-owner/date version/current uniqueness and
per-owner mutation idempotency. No old table alterations; no migration of
legacy rows and no data reset. Clear is a null tombstone; concurrency
serialized per owner, conditional writes use exact date revision and active
personal scoped grant checked inside transaction. Duplicate mutation retries
return saved receipt, including historical receipt after a later clear; a
new mutation cannot reuse UUID for changed input or another date.
The candidate image needs updated migrations/ (0032 SQL and _journal.json)
as well as compiled runtime. On API start existing runMigrations applies
exactly one append-only migration. Old runtime ignores new table/rows safely;
rollback previous software leaves new table and journal intact, NEVER drops
or rolls back database or user's exact-day entries. Reinstall newer software
resumes new settings. Migration can be verified in isolation: old 32 journal
entries -> new 33 -> old migrator still 33, legacy row digest identical and
new table row retained, old compiled resolver chooses existing legacy row as
before, new resolver chooses exact date. Full owner/business scope and
actual date-cache source verified independently.
