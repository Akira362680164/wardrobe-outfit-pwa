import { GarmentMeasurementsSchema, GarmentObservationSchema, GarmentWearProfileSchema, ObservationContextSchema, type GarmentMeasurements, type GarmentReviewIssue, type GarmentWearProfile } from "@wardrobe/cloud-contracts";
import { normalizeGarmentReview } from "./garment-review.js";
import { WorkspaceApiError } from "./errors.js";
import {
  normalizeGarmentCategory,
  normalizeSeasonList,
  normalizeStyleList,
  normalizeSubcategoryForCategory,
  normalizeSystemColorValue,
  type GarmentCategory,
  type SystemColor,
} from "@wardrobe/domain-catalog";

/** Forward-compatible stored observation schema: preserves unknown future keys across unrelated edits. */
export const GarmentObservationStoredSchema = GarmentObservationSchema.extend({
  context: ObservationContextSchema.passthrough().optional(),
}).passthrough();

/** Forward-compatible read observation schema: strips unknown future keys without dropping valid records. */
export const GarmentObservationReadSchema = GarmentObservationSchema.extend({
  context: ObservationContextSchema.strip().optional(),
}).strip();

type NormalizedColorInfo =
  | { mode: "single"; primary: SystemColor | "未标注" }
  | { mode: "main_with_accent"; primary: SystemColor; accents: SystemColor[] }
  | { mode: "multicolor"; primaries: SystemColor[] };

export function validateGarmentMeasurements(value:unknown):GarmentMeasurements|undefined {
  if(value===null||value===undefined)return undefined;
  const parsed=GarmentMeasurementsSchema.safeParse(value);
  if(!parsed.success)throw new WorkspaceApiError(422,"invalid_request","成衣尺寸必须是可信官方成衣表或本人实测的厘米数据；官方表需实际购买尺码及公开商品/尺寸表链接。未知请留空");
  return parsed.data;
}

export function validateGarmentWearProfile(value:unknown):GarmentWearProfile|undefined {
  if(value===null||value===undefined)return undefined;
  const parsed=GarmentWearProfileSchema.safeParse(value);
  if(!parsed.success)throw new WorkspaceApiError(422,"invalid_request","衣物动态档案 wearProfile 格式无效");
  return parsed.data;
}

export function normalizeGarmentPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const detected:GarmentReviewIssue[]=[];
  const next=normalizeCatalogItemPayload(payload,detected);
  normalizeGarmentReview(payload,next,detected);
  const measurements=validateGarmentMeasurements(payload.measurements);
  if(measurements!==undefined)next.measurements=measurements;
  else delete next.measurements;
  if(Object.prototype.hasOwnProperty.call(payload,"wearProfile")){
    const wearProfile=validateGarmentWearProfile(payload.wearProfile);
    if(wearProfile!==undefined)next.wearProfile=wearProfile;
    else delete next.wearProfile;
  }
  if(Array.isArray(payload.observations)){
    const kept=payload.observations.flatMap(entry=>{
      const parsed=GarmentObservationStoredSchema.safeParse(entry);
      return parsed.success?[parsed.data]:[];
    });
    if(kept.length)next.observations=kept;
    else delete next.observations;
  }
  return next;
}

export function normalizeWishlistPayload(payload: Record<string, unknown>): Record<string, unknown> {
  return normalizeCatalogItemPayload(payload);
}

export function normalizeWorkspacePayload(
  resource: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (resource === "garments") return normalizeGarmentPayload(payload);
  if (resource === "wishlist") return normalizeWishlistPayload(payload);
  return payload;
}

function normalizeCatalogItemPayload(payload: Record<string, unknown>, detected?:GarmentReviewIssue[]): Record<string, unknown> {
  const next = { ...payload };
  for(const [key,max] of [["productColorName",120],["productColorCode",80]] as const) {
    const raw=payload[key];
    if(typeof raw==="string" && raw.trim() && raw.trim().length<=max) next[key]=raw.trim(); else delete next[key];
  }
  let needsReview = payload.needsReview === true;

  const category = normalizeGarmentCategory(payload.category);
  const normalizedCategory: GarmentCategory = category ?? "tops";
  next.category = normalizedCategory;
  if (!category) {needsReview = true;detected?.push({field:"category",reason:"提交的分类为空或不在支持分类中，已采用暂定分类",status:"pending"});}

  const rawSubcategory = typeof payload.subcategory === "string" ? payload.subcategory.trim() : "";
  const subcategory = normalizeSubcategoryForCategory(normalizedCategory, rawSubcategory);
  if (subcategory) next.subcategory = subcategory;
  else delete next.subcategory;
  if (rawSubcategory && !subcategory) {needsReview = true;detected?.push({field:"subcategory",reason:"提交的细分类与当前大类不匹配或无法识别",status:"pending"});}

  const normalizedColors = normalizeColorInfo(payload.colors);
  next.colors = normalizedColors.colors;
  if (normalizedColors.needsReview || (detected && normalizedColors.colors.mode==="single" && normalizedColors.colors.primary==="未标注")) {needsReview = true;detected?.push({field:"colors",reason:"提交的颜色无法确认或不在有效色调中",status:"pending"});}

  const seasons = normalizeSeasonList(payload.seasons);
  next.seasons = seasons;
  if (hasInvalidEnumValues(payload.seasons, seasons)) {needsReview = true;detected?.push({field:"seasons",reason:"提交的季节包含无法识别的值",status:"pending"});}

  const styles = normalizeStyleList(payload.styles);
  next.styles = styles;
  if (hasInvalidEnumValues(payload.styles, styles)) {needsReview = true;detected?.push({field:"styles",reason:"提交的风格包含无法识别的值",status:"pending"});}

  if (needsReview) next.needsReview = true;
  else if (payload.needsReview === false) next.needsReview = false;
  else delete next.needsReview;

  return next;
}

function normalizeColorInfo(value: unknown): { colors: NormalizedColorInfo; needsReview: boolean } {
  if (!isRecord(value)) return fallbackColors();

  if (value.mode === "single") {
    if (value.primary === "未标注") return { colors: { mode: "single", primary: "未标注" }, needsReview: false };
    const primary = normalizeSystemColorValue(value.primary);
    return primary ? { colors: { mode: "single", primary }, needsReview: false } : fallbackColors();
  }

  if (value.mode === "main_with_accent") {
    const primary = normalizeSystemColorValue(value.primary);
    if (!primary) return fallbackColors();
    const accents = normalizeColorArray(value.accents, primary);
    return {
      colors: { mode: "main_with_accent", primary, accents: accents.values },
      needsReview: accents.hadInvalid,
    };
  }

  if (value.mode === "multicolor") {
    const primaries = normalizeColorArray(value.primaries);
    if (primaries.values.length === 0) return fallbackColors();
    return {
      colors: { mode: "multicolor", primaries: primaries.values },
      needsReview: primaries.hadInvalid,
    };
  }

  return fallbackColors();
}

function normalizeColorArray(value: unknown, excluded?: SystemColor): { values: SystemColor[]; hadInvalid: boolean } {
  if (!Array.isArray(value)) return { values: [], hadInvalid: value !== undefined };
  const values: SystemColor[] = [];
  let hadInvalid = false;
  for (const entry of value) {
    const normalized = normalizeSystemColorValue(entry);
    if (!normalized) {
      hadInvalid = true;
      continue;
    }
    if (normalized === excluded || values.includes(normalized)) continue;
    values.push(normalized);
  }
  return { values, hadInvalid };
}

function fallbackColors(): { colors: NormalizedColorInfo; needsReview: true } {
  return { colors: { mode: "single", primary: "未标注" }, needsReview: true };
}

function hasInvalidEnumValues(value: unknown, normalized: readonly string[]): boolean {
  if (value === undefined) return false;
  if (!Array.isArray(value)) return true;
  return value.some((entry) => typeof entry !== "string" || !normalized.includes(entry));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
