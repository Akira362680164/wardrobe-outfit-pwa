import type { GarmentMeasurements } from './utils/measurements';
export type { GarmentMeasurements } from './utils/measurements';
import {
  CATEGORY_LABELS,
  COLOR_CATALOG,
  GARMENT_STATUS_LABELS,
  SEASON_LABELS,
  STYLE_LABELS,
  SUBCATEGORY_LABELS,
} from './generated/catalog';

export type DataMode = 'mock' | 'muse' | 'dot';

export type ColorInfo =
  | { mode: 'single'; primary: string }
  | { mode: 'main_with_accent'; primary: string; accents: string[] }
  | { mode: 'multicolor'; primaries: string[] };

export type ColorMode = ColorInfo['mode'];

export interface TemperatureRange {
  minC?: number;
  maxC?: number;
}

export type GarmentStatus = 'active' | 'laundry' | 'repair' | 'archived';
export type WishlistStatus = 'interested' | 'rejected' | 'archived' | 'purchased';
export type WishlistVerdict = 'worth_buying' | 'consider' | 'not_recommended' | 'unknown';
export type OutfitSource = 'ai_generated' | 'real_photo';
export type PlanRole = 'primary' | 'backup';
export type PlanStatus = 'planned' | 'worn' | 'skipped';

export interface ImageProvenance {
  kind: 'official_product' | 'verified_retail' | 'owner_photo' | 'ai_reconstruction' | 'ai_generated_outfit';
  sourceUrl?: string;
  note?: string;
  checkedOn?: string;
}

export type LayoutLayerRole = 'shell' | 'outer' | 'mid' | 'base';
export type LayoutBodyZone =
  | 'head'
  | 'upper'
  | 'one_piece'
  | 'lower'
  | 'feet'
  | 'bag'
  | 'ear'
  | 'neck'
  | 'wrist'
  | 'waist'
  | 'chest'
  | 'other';

export interface OutfitLayoutMember {
  garmentId: string;
  layerRole?: LayoutLayerRole;
  layerOrder?: number;
  bodyZone?: LayoutBodyZone;
}

export interface ImageForegroundBox {
  x: number;
  y: number;
  w: number;
  h: number;
  fillRatio?: number;
}

export type SuitabilityLevel = 'preferred' | 'possible' | 'avoid';
export type FeatureSupport = 'confirmed' | 'partial' | 'none';
export type ProfileSource = 'owner' | 'verified_source' | 'ai_inferred';
export type StyleAxisLevel = 0 | 1 | 2 | 3;

export interface GarmentStyleAffinity {
  minimal?: StyleAxisLevel;
  classic?: StyleAxisLevel;
  casual?: StyleAxisLevel;
  tailored?: StyleAxisLevel;
  elegant?: StyleAxisLevel;
  sweet_romantic?: StyleAxisLevel;
  street?: StyleAxisLevel;
  vintage?: StyleAxisLevel;
  sporty?: StyleAxisLevel;
  outdoor_tech?: StyleAxisLevel;
}

export interface GarmentWearProfile {
  layerSuitability?: {
    base?: SuitabilityLevel;
    mid?: SuitabilityLevel;
    outer?: SuitabilityLevel;
    shell?: SuitabilityLevel;
  };
  sceneSuitability?: {
    commute?: SuitabilityLevel;
    business?: SuitabilityLevel;
    formal?: SuitabilityLevel;
    casual?: SuitabilityLevel;
    date_dinner?: SuitabilityLevel;
    hiking_outdoor?: SuitabilityLevel;
    sport?: SuitabilityLevel;
    travel?: SuitabilityLevel;
  };
  functionalFeatures?: {
    windproof?: FeatureSupport;
    waterproof?: FeatureSupport;
    breathable?: FeatureSupport;
    stretch?: FeatureSupport;
  };
  styleAffinity?: GarmentStyleAffinity;
  source?: ProfileSource;
  updatedAt?: string;
}

export type ObservationSource = 'owner' | 'actual_wear' | 'verified_source' | 'ai_inferred';
export type ObservationTopic = 'comfort' | 'fit' | 'condition' | 'styling' | 'layering' | 'care' | 'other';
export type ObservationSentiment = 'positive' | 'neutral' | 'negative';

export interface GarmentObservation {
  id: string;
  recordedAt: string;
  observedAt?: string;
  source: ObservationSource;
  topic?: ObservationTopic;
  sentiment?: ObservationSentiment;
  context?: {
    date?: string;
    scene?: string;
    planId?: string;
    outfitId?: string;
    layerRole?: LayoutLayerRole;
  };
  note: string;
  resolvedAt?: string;
  resolvedNote?: string;
}

export interface GarmentObservationHighlight {
  id: string;
  recordedAt: string;
  observedAt?: string;
  source: ObservationSource;
  topic?: ObservationTopic;
  sentiment?: ObservationSentiment;
  scene?: string;
  note: string;
}

export interface WardrobePreferenceProfile {
  workdayDefaultScene?: string;
  restDayDefaultScene?: string;
  thermalBias?: 'cold_sensitive' | 'normal' | 'heat_sensitive';
  styleNotes?: string;
  fitAndComfortNotes?: string;
  avoidNotes?: string;
  preferredScenes?: string[];
}

export interface ImageRef {
  assetId: string;
  thumbUrl: string;
  originalUrl: string;
  expiresAt: string;
  isPrimary: boolean;
  /** Pixel dimensions of the exact `thumbUrl` variant (when known). */
  width?: number;
  height?: number;
  /** Which stored variant `thumbUrl` points to. */
  thumbVariant?: 'original' | 'thumbnail';
  provenance?: ImageProvenance;
  foregroundBox?: ImageForegroundBox;
}

export interface ClosetLocation {
  id: string;
  name: string;
  note?: string;
  sortOrder: number;
}

export interface GarmentStyleAdvice {
  summary: string;
  scenes: string[];
  pairingTips: string[];
  avoidTips: string[];
  generatedAt: string;
}

export type ReviewField = 'category' | 'subcategory' | 'colors' | 'seasons' | 'styles' | 'temperatureRange' | 'material' | 'name' | 'legacy';
export type ReviewStatus = 'pending' | 'confirmed' | 'corrected' | 'skipped';
export interface ReviewIssue {
  field: ReviewField;
  reason: string;
  aiJudgment?: string;
  candidates?: string[];
  candidateDetails?: {value:string;reason?:string;confidence?:number}[];
  aiConfidence?: number;
  prompt?:string;
  ownerNote?:string;
  status?: ReviewStatus;
}

export interface Garment {
  id: string;
  revision: number;
  name: string;
  category: string;
  subcategory?: string;
  colors: ColorInfo;
  productColorName?: string;
  productColorCode?: string;
  seasons: string[];
  styles: string[];
  formality?: number;
  warmth?: number;
  temperatureRange?: TemperatureRange;
  material?: string;
  fitNotes?: string;
  measurements?: GarmentMeasurements;
  wearProfile?: GarmentWearProfile;
  observationCount?: number;
  unresolvedObservationCount?: number;
  observationHighlights?: GarmentObservationHighlight[];
  observations?: GarmentObservation[];
  notes?: string;
  price?: number;
  productUrl?: string;
  locationId: string;
  status: GarmentStatus;
  wornDates: string[];
  images: ImageRef[];
  aiStyleAdvice?: GarmentStyleAdvice;
  needsReview?: boolean;
  reviewIssues?: ReviewIssue[];
  createdAt: string;
  updatedAt: string;
}

export interface GarmentPatch {
  needsReview?: boolean;
  reviewIssues?: ReviewIssue[];
  name?: string;
  category?: string;
  subcategory?: string | null;
  colors?: ColorInfo;
  productColorName?: string | null;
  productColorCode?: string | null;
  seasons?: string[];
  styles?: string[];
  temperatureRange?: TemperatureRange | null;
  locationId?: string;
  status?: GarmentStatus;
  material?: string | null;
  price?: number | null;
  notes?: string | null;
  measurements?: GarmentMeasurements | null;
}

export interface GarmentFilter {
  needsReview?: boolean;
  query?: string;
  category?: string;
  subcategory?: string;
  colorFamily?: string;
  color?: string;
  season?: string;
  status?: GarmentStatus;
  locationId?: string;
}

export interface GarmentStats {
  total: number;
  laundry: number;
  repair: number;
  archived: number;
}

export interface WishlistAssessment {
  score?: number;
  verdict: WishlistVerdict;
  summary: string;
  matchReasons: string[];
  conflictReasons: string[];
  similarOwnedItemIds: string[];
  suggestedOutfits: Array<{
    title: string;
    itemIds: string[];
    reason: string;
    layoutMembers?: OutfitLayoutMember[];
  }>;
  generatedAt: string;
}

export interface WishlistItem {
  id: string;
  revision: number;
  name: string;
  category: string;
  subcategory?: string;
  colors: ColorInfo;
  productColorName?: string;
  productColorCode?: string;
  seasons: string[];
  styles: string[];
  temperatureRange?: TemperatureRange;
  material?: string;
  notes?: string;
  price?: number;
  productUrl?: string;
  status: WishlistStatus;
  images: ImageRef[];
  assessment?: WishlistAssessment;
  convertedGarmentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentImageInput {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
  provenance?: ImageProvenance;
}

export interface WishlistPatch {
  name?: string;
  category?: string;
  subcategory?: string | null;
  colors?: ColorInfo;
  productColorName?: string | null;
  productColorCode?: string | null;
  seasons?: string[];
  styles?: string[];
  temperatureRange?: TemperatureRange | null;
  material?: string | null;
  price?: number | null;
  productUrl?: string | null;
  notes?: string | null;
  image?: AgentImageInput | null;
}

export interface WishlistFilter {
  status?: WishlistStatus;
  verdict?: WishlistVerdict;
}

export interface SavedOutfit {
  id: string;
  revision: number;
  name: string;
  scene: string;
  favorite?: boolean;
  source: OutfitSource;
  coverImage: ImageRef | null;
  images?: ImageRef[];
  itemIds: string[];
  layoutMembers?: OutfitLayoutMember[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanEntry {
  id: string;
  revision: number;
  date: string;
  role: PlanRole;
  status: PlanStatus;
  title: string;
  scene?: string;
  outfitId?: string;
  itemIds: string[];
  layoutMembers?: OutfitLayoutMember[];
  notes?: string;
  updatedAt: string;
}

export interface PackingListItem {
  id: string;
  garmentId?: string;
  label: string;
  day?: string;
  category?: string;
  checked: boolean;
}

export interface PackingList {
  tripSlug: string;
  title: string;
  dates: string;
  locationSummary: string;
  weatherLocation?: { locationId: string; displayName: string; timezone: string } | null;
  revision: number;
  items: PackingListItem[];
  updatedAt: string;
}

export interface WeatherAttribution {
  label:string;
  url:string;
  sources?:string[];
  license?:string[];
}
export interface WeatherFeelsLikeRange {
  minC:number;maxC:number;fromLocalTime:'07:00';throughLocalTime:'19:00';sampleCount:13;
  updatedAt?:string;fetchedAt:string;stale:boolean;attribution:WeatherAttribution;
}
export interface WeatherHour {
  time:string;localTime:string;tempC:number;condition:string;weatherCode:string;isNight?:boolean;
  feelsLikeC?:number;precipitationProbability?:number;precipitationMm?:number;
  windSpeedKph?:number;windGustKph?:number;windDirectionDeg?:number;windScale?:string|number;humidity?:number;uvIndex?:number;
}
export interface WeatherAirQuality {
  date:string;city:string;locationId:string;kind:'current'|'daily';
  standardCode:string;standardName:string;index:number;displayIndex:string;level:string;category:string;
  color:{red:number;green:number;blue:number;alpha:number};
  advice?:string;sensitiveAdvice?:string;effect?:string;
  primaryPollutant?:{code:string;name:string;fullName:string};
  forecastStartTime?:string;forecastEndTime?:string;attribution:WeatherAttribution;fetchedAt:string;stale:boolean;
}
export interface WeatherDetail {
  date:string;city:string|null;locationId:string|null;timezone?:string|null;
  availabilityReason:WeatherForecast['availabilityReason'];
  hours:WeatherHour[];
  daily?:{sunrise?:string;sunset?:string;uvIndex?:number;precipitationMm?:number;minC?:number;maxC?:number;dayCondition?:string;nightCondition?:string;updatedAt?:string;fetchedAt?:string;stale?:boolean;attribution?:WeatherAttribution};
  hourlyUpdatedAt?:string;hourlyFetchedAt?:string;hourlyStale?:boolean;
  airQuality?:WeatherAirQuality;
  airQualityStatus?:WeatherForecast['availabilityReason'];
  attribution:WeatherAttribution|null;
}
export interface WeatherForecast {
  date:string;
  city:string|null;
  locationId:string|null;
  timezone?:string|null;
  locationSource:'travel'|'temporary_override'|'date_override'|'home_city'|'default_city'|null;
  availabilityReason:'available'|'locationless'|'forecast_out_of_range'|'provider_unavailable'|'insufficient_evidence';
  dayCondition?:string;
  nightCondition?:string;
  dayWeatherCode?:string;
  nightWeatherCode?:string;
  sunrise?:string;
  sunset?:string;
  minC?:number;
  maxC?:number;
  precipitationMm?:number;
  updatedAt?:string;
  fetchedAt?:string;
  stale?:boolean;
  feelsLikeRange?:WeatherFeelsLikeRange;
  currentTempC?:number;
  currentFeelsLikeC?:number;
  currentCondition?:string;
  currentWeatherCode?:string;
  currentUpdatedAt?:string;
  currentFetchedAt?:string;
  currentObservedAt?:string;
  currentIsNight?:boolean;
  currentStale?:boolean;
  attribution:WeatherAttribution|null;
}
export interface WeatherSummary {
  city: string;
  condition: string;
  tempC: number;
  minC: number;
  maxC: number;
  locationSource?: 'travel' | 'temporary_override' | 'date_override' | 'home_city' | 'default_city' | null;
  updatedAt?: string;
  stale?: boolean;
  feelsLikeC?: number;
  weatherCode?: string;
  isNight?: boolean;
  attribution?: WeatherAttribution | null;
}

export interface LatestPush {
  id: string;
  title: string;
  text: string;
  collageImage?: ImageRef | null;
  itemIds: string[];
  outfitId?: string;
  at: string;
}

export interface TodayView {
  date: string;
  weather: WeatherSummary | null;
  weatherLocationSettings?: Record<string, unknown>;
  weatherStatus?: Record<string, unknown>;
  forecast?:WeatherForecast|null;
  forecastDays?:WeatherForecast[];
  weatherDetail?:WeatherDetail|null;
  primary: PlanEntry | null;
  backups: PlanEntry[];
  worn: PlanEntry | null;
  nextTrip: {
    tripSlug: string;
    title: string;
    dates: string;
    locationSummary: string;
    checked: number;
    total: number;
  } | null;
  latestPush: LatestPush | null;
  syncVersion: number;
}

export interface ConnectionStatus {
  mode: DataMode;
  connected: boolean;
  wardrobeAlias?: string;
  scopes: string[];
  syncVersion: number;
  lastSyncedAt: string;
  releaseVersion?: string;
  gitCommit?: string | null;
  toolCount?: number;
  fullToolCount?: number;
  minClientVersion?: string;
  skillVersion?: string;
}

export interface SyncVersionResponse {
  syncVersion: number;
  updatedAt: string;
}

export type ErrorCode =
  | 'not_connected'
  | 'not_found'
  | 'revision_conflict'
  | 'mutation_conflict'
  | 'mutation_in_progress'
  | 'precondition_failed'
  | 'rate_limited'
  | 'validation'
  | 'server'
  | 'network';

export interface ActionErrorPayload {
  code: ErrorCode;
  message: string;
  current?: unknown;
}

export class ActionError extends Error {
  readonly code: ErrorCode;
  readonly current?: unknown;

  constructor(code: ErrorCode, message: string, current?: unknown) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
    this.current = current;
  }
}

export interface ListGarmentsResult {
  items: Garment[];
  nextCursor: string | null;
  total: number;
  stats: GarmentStats;
  syncVersion: number;
}

export interface ListWishlistResult {
  items: WishlistItem[];
  total: number;
  syncVersion: number;
}

export interface DataSource {
  readonly mode: DataMode;
  getSyncVersion: () => Promise<SyncVersionResponse>;
  getToday: (args?: { date?: string;includeWeatherDetail?:boolean }) => Promise<TodayView>;
  listGarments: (args?: {
    filter?: GarmentFilter;
    cursor?: string | null;
    limit?: number;
  }) => Promise<ListGarmentsResult>;
  getGarment: (args: { id: string }) => Promise<Garment>;
  listLocations: () => Promise<{ items: ClosetLocation[]; syncVersion: number }>;
  listOutfits: (args?: { source?: 'all' | OutfitSource }) => Promise<{
    items: SavedOutfit[];
    syncVersion: number;
  }>;
  getOutfit: (args: { id: string }) => Promise<SavedOutfit>;
  listPlans: (args: { month: string }) => Promise<{
    month: string;
    items: PlanEntry[];
    syncVersion: number;
  }>;
  listPackingLists: () => Promise<{ items: PackingList[]; syncVersion: number }>;
  getPackingList: (args: { tripSlug: string }) => Promise<PackingList>;
  listWishlist: (args?: { filter?: WishlistFilter }) => Promise<ListWishlistResult>;
  getWishlistItem: (args: { id: string }) => Promise<WishlistItem>;
  getConnectionStatus: () => Promise<ConnectionStatus>;

  updateGarment: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
    patch: GarmentPatch;
  }) => Promise<{ item: Garment; syncVersion: number }>;
  deleteGarment: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ deletedId: string; syncVersion: number }>;
  setPrimaryImage: (args: {
    garmentId: string;
    assetId: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ item: Garment; syncVersion: number }>;
  deleteGarmentImage: (args: {
    garmentId: string;
    assetId: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ item: Garment; syncVersion: number }>;
  adoptRecommendation: (args: {
    date: string;
    planId?: string;
    title: string;
    scene?: string;
    itemIds: string[];
    outfitId?: string;
    layoutMembers?: OutfitLayoutMember[];
    notes?: string;
    clientMutationId: string;
  }) => Promise<{ plan: PlanEntry; syncVersion: number }>;
  markWorn: (args: {
    date: string;
    planId?: string;
    garmentIds?: string[];
    outfitId?: string;
    expectedRevision?: number;
    clientMutationId: string;
  }) => Promise<{ plan: PlanEntry; syncVersion: number }>;
  cancelWorn: (args: {
    date: string;
    planId: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ plan: PlanEntry; syncVersion: number }>;
  swapBackup: (args: {
    date: string;
    backupPlanId: string;
    expectedRevision?: number;
    clientMutationId: string;
  }) => Promise<{ primary: PlanEntry; backups: PlanEntry[]; syncVersion: number }>;
  removePlan: (args: {
    planId: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ deletedId: string; syncVersion: number }>;
  togglePackingItem: (args: {
    tripSlug: string;
    itemId: string;
    checked: boolean;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ list: PackingList; syncVersion: number }>;
  updateOutfit: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
    patch: { name?: string; scene?: string };
  }) => Promise<{ item: SavedOutfit; syncVersion: number }>;
  deleteOutfit: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ deletedId: string; syncVersion: number }>;
  updateWishlistItem: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
    patch: WishlistPatch;
  }) => Promise<{ item: WishlistItem; syncVersion: number }>;
  setWishlistStatus: (args: {
    id: string;
    status: WishlistStatus;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ item: WishlistItem; createdGarment?: Garment; syncVersion: number }>;
  deleteWishlistItem: (args: {
    id: string;
    expectedRevision: number;
    clientMutationId: string;
  }) => Promise<{ deletedId: string; syncVersion: number }>;
  saveConnectionToken?: (args: {
    token: string;
    clientMutationId: string;
  }) => Promise<{ status: ConnectionStatus }>;
}

const COLOR_LABEL_MAP = new Map<string, string>(
  COLOR_CATALOG.map((entry) => [entry.value, entry.value]),
);

export const VERDICT_LABELS: Record<WishlistVerdict, string> = {
  worth_buying: '建议买',
  consider: '再想想',
  not_recommended: '不建议',
  unknown: '待评估',
};

export function getCategoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function getSubcategoryLabel(subcategory?: string): string {
  if (!subcategory) return '';
  return SUBCATEGORY_LABELS[subcategory] ?? subcategory;
}

export function getColorLabel(color: string): string {
  return COLOR_LABEL_MAP.get(color) ?? color;
}

export function getSeasonLabel(season: string): string {
  return SEASON_LABELS[season] ?? season;
}

export function getStyleLabel(style: string): string {
  return STYLE_LABELS[style] ?? style;
}

export function getGarmentStatusLabel(status: GarmentStatus): string {
  return GARMENT_STATUS_LABELS[status] ?? status;
}

export function getWishlistStatusLabel(status: WishlistStatus): string {
  return ({interested:"想买",purchased:"已买",rejected:"不考虑",archived:"历史归档"} as const)[status] ?? status;
}

export function getPrimaryColorValues(colors: ColorInfo): string[] {
  if (colors.mode === 'single') return [colors.primary];
  if (colors.mode === 'main_with_accent') return [colors.primary, ...colors.accents];
  return [...colors.primaries];
}

export function formatColorSummary(colors: ColorInfo): string {
  if (colors.mode === 'single') return getColorLabel(colors.primary);
  if (colors.mode === 'main_with_accent') {
    const accents = colors.accents.map(getColorLabel).join('、');
    return accents ? `${getColorLabel(colors.primary)}配${accents}` : getColorLabel(colors.primary);
  }
  return colors.primaries.map(getColorLabel).join(' / ');
}

export function formatTempRange(range?: TemperatureRange): string {
  if (!range) return '';
  const hasMin = typeof range.minC === 'number';
  const hasMax = typeof range.maxC === 'number';
  if (hasMin && hasMax) return `${range.minC}–${range.maxC}°C`;
  if (hasMin) return `≥${range.minC}°C`;
  if (hasMax) return `≤${range.maxC}°C`;
  return '';
}

export function formatPrice(price?: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) return '';
  return `¥${price.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`;
}

export function extractDomain(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export interface AttributeDraft {
  name: string;
  category: string;
  subcategory: string;
  colors: ColorInfo;
  productColorName?: string;
  productColorCode?: string;
  seasons: string[];
  styles: string[];
  minC: string;
  maxC: string;
  status: GarmentStatus;
  material: string;
  price: string;
  notes: string;
}

export function garmentToDraft(item: Garment): AttributeDraft {
  return {
    name: item.name,
    category: item.category,
    subcategory: item.subcategory ?? '',
    colors: cloneColorInfo(item.colors),
    productColorName: item.productColorName ?? "",
    productColorCode: item.productColorCode ?? "",
    seasons: [...item.seasons],
    styles: [...item.styles],
    minC: typeof item.temperatureRange?.minC === 'number' ? String(item.temperatureRange.minC) : '',
    maxC: typeof item.temperatureRange?.maxC === 'number' ? String(item.temperatureRange.maxC) : '',
    status: item.status,
    material: item.material ?? '',
    price: typeof item.price === 'number' ? String(item.price) : '',
    notes: item.notes ?? '',
  };
}

export function wishlistToDraft(item: WishlistItem): AttributeDraft {
  return {
    name: item.name,
    category: item.category,
    subcategory: item.subcategory ?? '',
    colors: cloneColorInfo(item.colors),
    productColorName: item.productColorName ?? "",
    productColorCode: item.productColorCode ?? "",
    seasons: [...item.seasons],
    styles: [...item.styles],
    minC: typeof item.temperatureRange?.minC === 'number' ? String(item.temperatureRange.minC) : '',
    maxC: typeof item.temperatureRange?.maxC === 'number' ? String(item.temperatureRange.maxC) : '',
    status: 'active',
    material: item.material ?? '',
    price: typeof item.price === 'number' ? String(item.price) : '',
    notes: item.notes ?? '',
  };
}

export function cloneColorInfo(colors: ColorInfo): ColorInfo {
  if (colors.mode === 'single') return { mode: 'single', primary: colors.primary };
  if (colors.mode === 'main_with_accent') {
    return { mode: 'main_with_accent', primary: colors.primary, accents: [...colors.accents] };
  }
  return { mode: 'multicolor', primaries: [...colors.primaries] };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

function sameColorInfo(a: ColorInfo, b: ColorInfo): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === 'single' && b.mode === 'single') return a.primary === b.primary;
  if (a.mode === 'main_with_accent' && b.mode === 'main_with_accent') {
    return a.primary === b.primary && sameStringArray(a.accents, b.accents);
  }
  if (a.mode === 'multicolor' && b.mode === 'multicolor') {
    return sameStringArray(a.primaries, b.primaries);
  }
  return false;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function buildTempRange(minRaw: string, maxRaw: string): TemperatureRange | null {
  const minC = parseOptionalNumber(minRaw);
  const maxC = parseOptionalNumber(maxRaw);
  if (minC === undefined && maxC === undefined) return null;
  const range: TemperatureRange = {};
  if (minC !== undefined) range.minC = minC;
  if (maxC !== undefined) range.maxC = maxC;
  return range;
}

function sameTempRange(a: TemperatureRange | null, b: TemperatureRange | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.minC === b.minC && a.maxC === b.maxC;
}

export function buildCommonPatch(initial: AttributeDraft, draft: AttributeDraft): WishlistPatch {
  const patch: WishlistPatch = {};
  const name = draft.name.trim();
  if (name !== initial.name.trim()) patch.name = name;
  if (draft.category !== initial.category) patch.category = draft.category;
  if (draft.subcategory !== initial.subcategory) {
    patch.subcategory = draft.subcategory ? draft.subcategory : null;
  }
  if (!sameColorInfo(initial.colors, draft.colors)) {
    patch.colors = cloneColorInfo(draft.colors);
  }
  for (const key of ["productColorName", "productColorCode"] as const) {
    const next = (draft[key] ?? "").trim();
    if (next !== (initial[key] ?? "").trim()) patch[key] = next || null;
  }
  const initSeasons = [...initial.seasons].sort();
  const nextSeasons = [...draft.seasons].sort();
  if (!sameStringArray(initSeasons, nextSeasons)) patch.seasons = [...draft.seasons];

  const initStyles = [...initial.styles].sort();
  const nextStyles = [...draft.styles].sort();
  if (!sameStringArray(initStyles, nextStyles)) patch.styles = [...draft.styles];

  const initTemp = buildTempRange(initial.minC, initial.maxC);
  const nextTemp = buildTempRange(draft.minC, draft.maxC);
  if (!sameTempRange(initTemp, nextTemp)) patch.temperatureRange = nextTemp;

  const initMaterial = initial.material.trim();
  const nextMaterial = draft.material.trim();
  if (nextMaterial !== initMaterial) patch.material = nextMaterial ? nextMaterial : null;

  const initPrice = parseOptionalNumber(initial.price);
  const nextPrice = parseOptionalNumber(draft.price);
  if (nextPrice !== initPrice) patch.price = nextPrice ?? null;

  const initNotes = initial.notes.trim();
  const nextNotes = draft.notes.trim();
  if (nextNotes !== initNotes) patch.notes = nextNotes ? nextNotes : null;

  return patch;
}

export function buildGarmentPatch(initial: AttributeDraft, draft: AttributeDraft): GarmentPatch {
  const patch: GarmentPatch = { ...buildCommonPatch(initial, draft) };
  if (draft.status !== initial.status) patch.status = draft.status;
  return patch;
}

export function buildWishlistPatch(initial: AttributeDraft, draft: AttributeDraft): WishlistPatch {
  return buildCommonPatch(initial, draft);
}

export function getPrimaryImage(images?: readonly ImageRef[] | null): ImageRef | undefined {
  if (!images || images.length === 0) return undefined;
  return images.find((img) => img.isPrimary) ?? images[0];
}

export function getPrimaryImageIndex(images?: readonly ImageRef[] | null): number {
  if (!images || images.length === 0) return 0;
  const idx = images.findIndex((img) => img.isPrimary);
  return idx >= 0 ? idx : 0;
}

export function validateAttributeDraft(draft: AttributeDraft): string | null {
  const name = draft.name.trim();
  if (!name) return '请填写名称';
  if (name.length > 200) return '名称请控制在 200 字以内';
  const colorErr = validateAttributeField(draft, 'colors');
  if (colorErr) return colorErr;
  const tempErr = validateAttributeField(draft, 'temperatureRange');
  if (tempErr) return tempErr;
  if (draft.price.trim()) {
    const p = parseOptionalNumber(draft.price);
    if (p === undefined || p < 0 || p > 100_000_000) return '价格请填写 0 到 100000000 之间的数字';
  }
  const matErr = validateAttributeField(draft, 'material');
  if (matErr) return matErr;
  if (draft.notes.trim().length > 4000) return '备注请控制在 4000 字以内';
  return null;
}

export function validateAttributeField(draft: AttributeDraft, field: ReviewField): string | null {
  if (field === 'legacy') return validateAttributeDraft(draft);
  if (field === 'name') {
    const name = draft.name.trim();
    if (!name) return '请填写名称';
    if (name.length > 200) return '名称请控制在 200 字以内';
    return null;
  }
  if (field === 'colors') {
    if (draft.colors.mode === 'main_with_accent') {
      if (draft.colors.accents.length < 1) return '主色+辅色模式请至少选择 1 个辅色';
      if (draft.colors.accents.length > 8) return '辅色最多选择 8 个';
    }
    if (
      draft.colors.mode === 'multicolor' &&
      (draft.colors.primaries.length < 2 || draft.colors.primaries.length > 8)
    ) {
      return '多色模式请选择 2 到 8 个主色';
    }
    return null;
  }
  if (field === 'temperatureRange') {
    const minC = parseOptionalNumber(draft.minC);
    const maxC = parseOptionalNumber(draft.maxC);
    if (draft.minC.trim() && (minC === undefined || minC < -100 || minC > 100)) {
      return '最低适穿温度请在 -100°C 到 100°C 之间';
    }
    if (draft.maxC.trim() && (maxC === undefined || maxC < -100 || maxC > 100)) {
      return '最高适穿温度请在 -100°C 到 100°C 之间';
    }
    if (minC !== undefined && maxC !== undefined && minC > maxC) {
      return '最低温度不能高于最高温度';
    }
    return null;
  }
  if (field === 'material') {
    if (draft.material.trim().length > 300) return '材质请控制在 300 字以内';
    return null;
  }
  return null;
}
