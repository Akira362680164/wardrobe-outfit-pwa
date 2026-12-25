import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  LocationDateOverrideSchema,
  UserLocationProfileSchema,
  WeatherLocationCandidatesResponseSchema,
  type DeleteLocationOverrideCommand,
  type DeleteLocationProfileCommand,
  type LocationDateOverride,
  type LocationDateOverrideState,
  type PutLocationOverrideCommand,
  type PutLocationProfileCommand,
  type UserLocationProfile,
  type WeatherLocationCandidate,
  type WeatherLocationRef,
  WeatherLocationRefSchema,
} from "@wardrobe/cloud-contracts";
import { getPostgresPool } from "../db/client.js";
import type { QWeatherProviderLike } from "./qweather-provider.js";
import { WorkspaceApiError } from "../workspace/errors.js";

export class LocationMutationConflictError extends Error {
  readonly statusCode = 409;
  constructor(public readonly code: "mutation_conflict" | "revision_conflict", public readonly serverData?: unknown) { super(code); }
}
export class LocationUnavailableError extends Error {
  readonly statusCode = 503; readonly code = "weather_unavailable"; constructor() { super("weather_unavailable"); }
}

export interface ExactDateOverrideState {
  date:string;location:WeatherLocationRef|null;revision:number;updatedAt:string|null;
}
export interface ExactDateOverrideCommand {
  date:string;locationId:string|null;expectedRevision:number;clientMutationId:string;
}
export interface ExactDateOverrideListOptions {
  startDate: string;
  endDate: string;
  cursor?: string | null;
  limit: number;
  includeCleared: boolean;
}
export interface WeatherLocationServiceLike {
  getProfile(userId: string): Promise<UserLocationProfile | { homeCity: null; revision: 0; updatedAt: null }>;
  putProfile(userId: string, command: PutLocationProfileCommand): Promise<UserLocationProfile>;
  deleteProfile(userId: string, command: DeleteLocationProfileCommand): Promise<UserLocationProfile>;
  getOverride(userId: string): Promise<LocationDateOverrideState>;
  getDateOverrides?(userId:string,dates:string[]):Promise<ExactDateOverrideState[]>;
  listDateOverrides?(userId:string,options:ExactDateOverrideListOptions):Promise<{items:ExactDateOverrideState[];nextCursor:string|null}>;
  setDateOverride?(userId:string,command:ExactDateOverrideCommand):Promise<ExactDateOverrideState>;
  putOverride(userId: string, command: PutLocationOverrideCommand): Promise<LocationDateOverrideState>;
  deleteOverride(userId: string, command: DeleteLocationOverrideCommand): Promise<LocationDateOverrideState>;
  search(userId: string, query: string): Promise<{ candidates: WeatherLocationCandidate[] }>;
  resolveDevice(userId: string, longitude: number, latitude: number): Promise<{ candidates: WeatherLocationCandidate[] }>;
}

interface GeoProvider {
  getLocationById(locationId: string, signal?: AbortSignal): Promise<WeatherLocationCandidate>;
  searchLocations(query: string, signal?: AbortSignal): Promise<WeatherLocationCandidate[]>;
  resolveCoordinates(longitude: number, latitude: number, signal?: AbortSignal): Promise<WeatherLocationCandidate[]>;
}

export class WeatherLocationService implements WeatherLocationServiceLike {
  private readonly approvedOwnersOnly: boolean;
  constructor(private readonly pool: Pool | undefined, private readonly provider: GeoProvider, private readonly clock: () => Date = () => new Date(),
    private readonly agentGrantId?: string, options: { approvedOwnersOnly?: boolean } = {}) {
    this.approvedOwnersOnly = options.approvedOwnersOnly ?? true;
  }

  private async verifyAgentGrant(client: PoolClient, userId: string, lock: boolean) {
    if (!this.agentGrantId) return;
    const ownerClause = this.approvedOwnersOnly ? "and g.client='personal' and u.agent_owner_key is not null" : "";
    const lockClause = lock ? "for share of g,u" : "";
    const authorized = await client.query(`select g.id from personal_agent_grants g join users u on u.id=g.user_id
      where g.id=$1 and g.user_id=$2 and g.revoked_at is null and u.disabled_at is null
      ${ownerClause} and g.scopes @> array['wardrobe:read','wardrobe:write']::text[] ${lockClause}`, [this.agentGrantId, userId]);
    if (!authorized.rows.length) throw new WorkspaceApiError(403, "auth", "没有天气城市设置权限");
  }

  async getProfile(userId: string) {
    const row = (await this.database().query("select * from user_location_profiles where user_id=$1 and is_current=true", [userId])).rows[0];
    return row ? profile(row) : { homeCity: null, revision: 0 as const, updatedAt: null };
  }
  async putProfile(userId: string, command: PutLocationProfileCommand) {
    const fingerprint = digest({ operation: "put", ...command });
    const replay = await this.findProfileMutation(userId, command.clientMutationId, fingerprint); if (replay && !this.agentGrantId) return replay;
    const location = replay ? null : await this.provider.getLocationById(command.locationId);
    return this.mutateProfile(userId, command, fingerprint, location);
  }
  async deleteProfile(userId: string, command: DeleteLocationProfileCommand) {
    const fingerprint = digest({ operation: "delete", ...command });
    const replay = await this.findProfileMutation(userId, command.clientMutationId, fingerprint); if (replay && !this.agentGrantId) return replay;
    return this.mutateProfile(userId, command, fingerprint, null);
  }
  async getOverride(userId: string) {
    const row = (await this.database().query("select * from location_date_overrides where user_id=$1 and is_current=true", [userId])).rows[0];
    return row ? overrideState(row) : { override: null, revision: 0, updatedAt: null };
  }
  async getDateOverrides(userId:string,dates:string[]):Promise<ExactDateOverrideState[]> {
    const rows=(await this.database().query("select *,target_date::text as target_date from weather_exact_date_overrides where user_id=$1 and is_current=true and target_date=any($2::date[])",[userId,dates])).rows;
    const byDate=new Map(rows.map(row=>[row.target_date,exactState(row)]));
    return dates.map(date=>byDate.get(date)??{date,location:null,revision:0,updatedAt:null});
  }
  async listDateOverrides(userId:string,options:ExactDateOverrideListOptions):Promise<{items:ExactDateOverrideState[];nextCursor:string|null}> {
    const limit=Math.max(1,Math.min(100,Math.trunc(options.limit)));
    const rows=(await this.database().query(
      `select *,target_date::text as target_date
       from weather_exact_date_overrides
       where user_id=$1
         and is_current=true
         and weather_exact_date_overrides.target_date >= $2::date
         and weather_exact_date_overrides.target_date <= $3::date
         and ($4::boolean or location_id is not null)
         and ($5::date is null or weather_exact_date_overrides.target_date > $5::date)
       order by weather_exact_date_overrides.target_date asc
       limit $6`,
      [userId,options.startDate,options.endDate,options.includeCleared,options.cursor??null,limit+1],
    )).rows;
    const hasMore=rows.length>limit;
    const items=rows.slice(0,limit).map(exactState);
    return {items,nextCursor:hasMore?items[items.length-1]!.date:null};
  }
  async setDateOverride(userId:string,command:ExactDateOverrideCommand):Promise<ExactDateOverrideState> {
    if(!this.agentGrantId)throw new WorkspaceApiError(403,"auth","没有精确日期天气设置权限");
    // Step 1 (outside tx): cheap read-only auth, replay, and revision checks
    // before any external QWeather call so replays/conflicts never hit provider
    // or hold database locks across network I/O.
    const fingerprint=digest({operation:"date_override",date:command.date,locationId:command.locationId,expectedRevision:command.expectedRevision,clientMutationId:command.clientMutationId});
    const preClient=await this.database().connect();
    try {
      await this.verifyAgentGrant(preClient,userId,false);
      const replay=(await preClient.query("select *,target_date::text as target_date from weather_exact_date_overrides where user_id=$1 and client_mutation_id=$2",[userId,command.clientMutationId])).rows[0];
      if(replay){
        if(replay.mutation_fingerprint!==fingerprint)throw new LocationMutationConflictError("mutation_conflict");
        return exactState(replay);
      }
      const previous=(await preClient.query("select *,target_date::text as target_date from weather_exact_date_overrides where user_id=$1 and target_date=$2 and is_current=true",[userId,command.date])).rows[0];
      const revision=Number(previous?.revision??0);
      if(revision!==command.expectedRevision)throw new LocationMutationConflictError("revision_conflict",{date:command.date,revision});
    } finally { preClient.release(); }
    // Step 2 (outside tx): resolve location with QWeather without holding locks.
    const loc=command.locationId===null?null:await this.provider.getLocationById(command.locationId);
    // Step 3 (short tx): lock grant/user, re-verify auth, replay, revision, and commit.
    const client=await this.database().connect();
    try {
      await client.query("begin");
      await this.verifyAgentGrant(client,userId,true);
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`location-exact-date:${userId}`]);
      const replay=(await client.query("select *,target_date::text as target_date from weather_exact_date_overrides where user_id=$1 and client_mutation_id=$2",[userId,command.clientMutationId])).rows[0];
      if(replay){
        if(replay.mutation_fingerprint!==fingerprint)throw new LocationMutationConflictError("mutation_conflict");
        await client.query("commit");return exactState(replay);
      }
      const previous=(await client.query("select *,target_date::text as target_date from weather_exact_date_overrides where user_id=$1 and target_date=$2 and is_current=true",[userId,command.date])).rows[0];
      const revision=Number(previous?.revision??0);
      if(revision!==command.expectedRevision)throw new LocationMutationConflictError("revision_conflict",{date:command.date,revision});
      const now=this.clock();
      if(previous)await client.query("update weather_exact_date_overrides set is_current=false,superseded_at=$2,updated_at=$2 where id=$1",[previous.id,now]);
      const row=(await client.query(`insert into weather_exact_date_overrides (user_id,target_date,location_id,display_name,timezone,centroid_latitude,centroid_longitude,revision,client_mutation_id,mutation_fingerprint,created_at,updated_at)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) returning *,target_date::text as target_date`,
        [userId,command.date,loc?.locationId??null,loc?.displayName??null,loc?.timezone??null,loc?.centroidLatitude??null,loc?.centroidLongitude??null,revision+1,command.clientMutationId,fingerprint,now])).rows[0]!;
      const output=exactState(row);await client.query("commit");return output;
    }catch(error){await client.query("rollback").catch(()=>{});throw error;}finally{client.release();}
  }
  async putOverride(userId: string, command: PutLocationOverrideCommand) {
    // Legacy device confirmation and explicitly selected conversational city
    // are distinct. Both are temporary today/tomorrow, never a GPS inference.
    const source = this.agentGrantId ? "manual_city" : "device_location";
    const fingerprint = digest({ operation: "put", ...command, ...(this.agentGrantId ? { source } : {}) });
    const replay = await this.findOverrideMutation(userId, command.clientMutationId, fingerprint); if (replay !== undefined && !this.agentGrantId) return replay;
    const location = replay !== undefined ? null : await this.provider.getLocationById(command.locationId);
    return this.mutateOverride(userId, command, fingerprint, location, source);
  }
  async deleteOverride(userId: string, command: DeleteLocationOverrideCommand) {
    const fingerprint = digest({ operation: "delete", ...command });
    const replay = await this.findOverrideMutation(userId, command.clientMutationId, fingerprint); if (replay !== undefined && !this.agentGrantId) return replay;
    return this.mutateOverride(userId, command, fingerprint, null);
  }
  async search(_userId: string, query: string) { return WeatherLocationCandidatesResponseSchema.parse({ candidates: await this.provider.searchLocations(query) }); }
  async resolveDevice(_userId: string, longitude: number, latitude: number) { return WeatherLocationCandidatesResponseSchema.parse({ candidates: await this.provider.resolveCoordinates(round2(longitude), round2(latitude)) }); }

  private async findProfileMutation(userId: string, mutationId: string, fingerprint: string) {
    const row = (await this.database().query("select * from user_location_profiles where user_id=$1 and client_mutation_id=$2", [userId, mutationId])).rows[0];
    if (!row) return null; if (row.mutation_fingerprint !== fingerprint) throw new LocationMutationConflictError("mutation_conflict"); return profile(row);
  }
  private async findOverrideMutation(userId: string, mutationId: string, fingerprint: string): Promise<LocationDateOverrideState | undefined> {
    const row = (await this.database().query("select * from location_date_overrides where user_id=$1 and client_mutation_id=$2", [userId, mutationId])).rows[0];
    if (!row) return undefined; if (row.mutation_fingerprint !== fingerprint) throw new LocationMutationConflictError("mutation_conflict"); return overrideState(row);
  }
  private async mutateProfile(userId: string, command: PutLocationProfileCommand | DeleteLocationProfileCommand, fingerprint: string, location: WeatherLocationCandidate | null) {
    return this.transaction("profile", userId, command.expectedRevision, command.clientMutationId, fingerprint, async (client, revision, now) => {
      const row = (await client.query(`insert into user_location_profiles (user_id,location_id,display_name,timezone,centroid_latitude,centroid_longitude,revision,client_mutation_id,mutation_fingerprint,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) returning *`, [userId, location?.locationId ?? null, location?.displayName ?? null, location?.timezone ?? null, location?.centroidLatitude ?? null, location?.centroidLongitude ?? null, revision, command.clientMutationId, fingerprint, now])).rows[0]!;
      return profile(row);
    });
  }
  private async mutateOverride(userId: string, command: PutLocationOverrideCommand | DeleteLocationOverrideCommand, fingerprint: string, location: WeatherLocationCandidate | null, source: "device_location" | "manual_city" = "device_location") {
    return this.transaction("override", userId, command.expectedRevision, command.clientMutationId, fingerprint, async (client, revision, now) => {
      const today = localDate(now, "Asia/Shanghai"); const tomorrow = addDate(today, 1);
      const row = (await client.query(`insert into location_date_overrides (user_id,location_id,display_name,timezone,centroid_latitude,centroid_longitude,effective_from,effective_through,source,confirmed_at,revision,client_mutation_id,mutation_fingerprint,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14) returning *`, [userId, location?.locationId ?? null, location?.displayName ?? null, location?.timezone ?? null, location?.centroidLatitude ?? null, location?.centroidLongitude ?? null, location ? today : null, location ? tomorrow : null, location ? source : null, location ? now : null, revision, command.clientMutationId, fingerprint, now])).rows[0]!;
      return overrideState(row);
    });
  }
  private async transaction<T>(kind: "profile" | "override", userId: string, expectedRevision: number, mutationId: string, fingerprint: string, insert: (client: PoolClient, revision: number, now: Date) => Promise<T>): Promise<T> {
    const table = kind === "profile" ? "user_location_profiles" : "location_date_overrides";
    const client = await this.database().connect();
    try {
      await client.query("begin");
      if (this.agentGrantId) {
        // Verify the specific active grant again inside the mutation
        // transaction, before replay or write. A concurrent revoke cannot race.
        await this.verifyAgentGrant(client, userId, true);
      }
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`location-${kind}:${userId}`]);
      const replay = (await client.query(`select * from ${table} where user_id=$1 and client_mutation_id=$2`, [userId, mutationId])).rows[0];
      if (replay) {
        if (replay.mutation_fingerprint !== fingerprint) throw new LocationMutationConflictError("mutation_conflict");
        await client.query("commit");
        return (kind === "profile" ? profile(replay) : overrideState(replay)) as T;
      }
      const current = (await client.query(`select * from ${table} where user_id=$1 and is_current=true`, [userId])).rows[0];
      const revision = Number(current?.revision ?? 0) + 1;
      if (Number(current?.revision ?? 0) !== expectedRevision) throw new LocationMutationConflictError("revision_conflict", { revision: Number(current?.revision ?? 0) });
      const now = this.clock();
      if (current) await client.query(`update ${table} set is_current=false,superseded_at=$2,updated_at=$2 where id=$1`, [current.id, now]);
      const output = await insert(client, revision, now); await client.query("commit"); return output;
    } catch (error) { await client.query("rollback").catch(() => {}); throw error; } finally { client.release(); }
  }
  private database() { return this.pool ?? getPostgresPool(); }
}

function location(row: QueryResultRow) { return { locationId: row.location_id, displayName: row.display_name, timezone: row.timezone, ...(row.centroid_latitude === null ? {} : { centroidLatitude: row.centroid_latitude }), ...(row.centroid_longitude === null ? {} : { centroidLongitude: row.centroid_longitude }) }; }
function profile(row: QueryResultRow) { return UserLocationProfileSchema.parse({ homeCity: row.location_id ? location(row) : null, revision: row.revision, updatedAt: row.created_at.toISOString() }); }
function override(row: QueryResultRow) { return LocationDateOverrideSchema.parse({ id: row.id, location: location(row), effectiveFrom: dateValue(row.effective_from), effectiveThrough: dateValue(row.effective_through), source: row.source, confirmedAt: row.confirmed_at.toISOString(), revision: row.revision }); }
function exactState(row:QueryResultRow):ExactDateOverrideState {
  return {date:dateValue(row.target_date),location:row.location_id?WeatherLocationRefSchema.parse(location(row)):null,revision:row.revision,updatedAt:row.created_at.toISOString()};
}
function overrideState(row: QueryResultRow): LocationDateOverrideState { return { override: row.location_id ? override(row) : null, revision: row.revision, updatedAt: row.created_at.toISOString() }; }
function dateValue(value: string | Date) { return typeof value === "string" ? value : localDate(value, "Asia/Shanghai"); }
function digest(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function round2(value: number) { return Math.round((value + Number.EPSILON) * 100) / 100; }
function localDate(value: Date, timezone: string) { const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value); const get = (type: string) => parts.find((part) => part.type === type)?.value; return `${get("year")}-${get("month")}-${get("day")}`; }
function addDate(value: string, days: number) { const date = new Date(`${value}T00:00:00.000Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); }

export function unavailableLocationService(): WeatherLocationServiceLike {
  const fail = async () => { throw new LocationUnavailableError(); };
  return { getProfile: fail, putProfile: fail, deleteProfile: fail, getOverride: fail, getDateOverrides: fail, listDateOverrides: fail, setDateOverride: fail, putOverride: fail, deleteOverride: fail, search: fail, resolveDevice: fail } as WeatherLocationServiceLike;
}

export function providerAsGeo(provider: QWeatherProviderLike): GeoProvider { return provider; }
