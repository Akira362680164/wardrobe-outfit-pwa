import type { CollageRole, ImageForegroundBox, LayoutItem } from './collageLayout';
import { familyForItem, parseExplicitCapacityLiters, type BagFamily, type BagLayoutItem } from './bagLayout';
import { usableGarmentMeasurements, type GarmentMeasurements } from './measurements';
export type NaturalAxis = 'width' | 'height';
// E1 direct physical axis, E2 comparable secondary axis, E3 style/capacity,
// E4 category/shape prior, E5 unknown. None of these are written to a record.
export type NaturalSource = 'E1' | 'E2' | 'E3' | 'E4' | 'E5';
export type NaturalBagMode = 'accessory' | 'adaptive' | 'dedicated';
export interface NaturalItem {
  axis: NaturalAxis; reference: number; source: NaturalSource;
  frameW: number; frameH: number;
  foreground: ImageForegroundBox; body: ImageForegroundBox;
  bagMode?: NaturalBagMode; flags: string[];
}
const PX_PER_CM = 2;
const CONFLICT_LIMIT = 0.15;
const round2 = (v: number): number => Math.round(v * 100) / 100;
const pushFlag = (flags: string[], flag: string): void => { if (!flags.includes(flag)) flags.push(flag); };
const scale = (axis: NaturalAxis, reference: number, source: NaturalSource, bagMode?: NaturalBagMode): CoreScale =>
  bagMode ? { axis, reference, source, bagMode } : { axis, reference, source };
const OUTER_SUBS = new Set(['overcoat', 'trench_coat', 'down_jacket', 'padded_fleece', 'suit_jacket', 'denim_jacket', 'baseball_jacket', 'jacket', 'leather_jacket', 'fur', 'cape', 'hardshell', 'softshell', 'wind_shell', 'down_vest', 'vest', 'insulated_jacket', 'raincoat', 'blazer', 'bomber_jacket', 'fleece_jacket']);
const LONG_OUTER_SUBS = new Set(['overcoat', 'trench_coat']);
const KNIT_SUBS = new Set(['sweater_knit', 'hoodie_sweatshirt', 'shirt', 'blouse', 'cardigan', 'shirt_oxford', 'shirt_dress', 'shirt_flannel', 'shirt_linen', 'knit_turtleneck', 'fleece_jacket', 'knit_vest', 'wide_sleeve']);
const INNER_SUBS = new Set(['t_shirt', 'polo', 'camisole', 'tank_top', 'tube_top', 'sports_top', 'base_layer']);
const LEGGING_SUBS = new Set(['leggings', 'thermal_pants', 'tights', 'yoga_pants']);
const SKIRT_SUBS = new Set(['pencil_skirt', 'pinafore_skirt', 'tutu_skirt', 'a_line_skirt', 'pleated_skirt', 'other_skirts', 'denim_skirt', 'wrap_skirt', 'mermaid_skirt', 'skort']);
const TALL_BOOT_SUBS = new Set(['long_boots', 'rain_boots']);
const SHORT_BOOT_SUBS = new Set(['ankle_boots', 'chelsea_boots', 'snow_boots', 'hiking_boots']);
const WIDE_HAT_SUBS = new Set(['sun_hat', 'beach_hat']);
const R = {
  long: /长款|加长|过膝|及踝|拖地|超长|长羽绒|长版|长下摆|长裙|长风衣|长大衣|maxi|\blong\b(?![\s-]*(?:sleeve|sleeved|袖))/i,
  short: /短款|短版|短羽绒|短外套|短夹克|短大衣|短风衣|短连体|超短|露脐|短裙|迷你裙|\bcrop(?:ped)?\b|\bmini\b/i,
  wideSleeve: /宽袖|喇叭袖|蝙蝠袖|灯笼袖|泡泡袖|wide\s*sleeve|oversized?\s*sleeve|batwing|bell\s*sleeve/i,
  knit: /抓绒|针织|开衫|衬衫|卫衣|毛衣|衬衣|fleece|knit|cardigan|shirt|sweater|hoodie|blouse|宽袖|wide\s*sleeve/i,
  inner: /T恤|t恤|t-shirt|\btee\b|吊带|抹胸|打底|贴身|内搭|背心|tank|camisole|tube\s*top|base\s*layer|速干/i,
  outer: /外套|大衣|风衣|夹克|羽绒|冲锋衣|雨衣|皮草|斗篷|西装|overcoat|trench|jacket|coat|parka|hardshell|softshell/i,
  shorts: /短裤|热裤|\bshorts?\b/i,
  legging: /打底裤|紧身裤|秋裤|leggings?|tights|thermal\s*pants|yoga\s*pants/i,
  longSkirt: /及踝|拖地|长裙|超长裙|\bmaxi\b|long\s*skirt/i,
  shortSkirt: /短裙|迷你裙|超短裙|\bmini\s*skirt\b|crop(?:ped)?\s*skirt/i,
  midSkirt: /中裙|中长裙|及膝|\bmidi\b/i,
  tallBoot: /高靴|长靴|长筒靴|过膝靴|及膝靴|knee[- ]?high|thigh[- ]?high|tall\s*boots?/i,
  shortBoot: /短靴|踝靴|切尔西靴|雪地靴|ankle\s*boots?|chelsea|short\s*boots?/i,
  singleShoe: /单只|一只|单个|侧面单鞋|单鞋侧面|single\s*shoe|one\s*shoe/i,
  pairShoe: /双鞋|一双|一对|成对|两只|左右脚|pair(?:\s+of)?\s*shoes|two\s*shoes/i,
  onlyOneShoe: /仅一只|只有一只|仅单只|单只可见|单只清晰|only\s+one\s+shoe|one\s+shoe\s+visible/i,
  wideBrim: /宽檐|大檐|草帽|遮阳帽|太阳帽|wide[- ]brim|sun\s*hat|beach\s*hat/i,
  hat: /帽|\bhat\b|\bcap\b|beret/i,
  smallAcc: /小饰品|小配饰|小挂件|迷你饰品|迷你|tiny|small\s*(?:accessory|jewelry|item)/i,
};
const ACC_GROUPS: Array<[string, string[], RegExp, number]> = [
  ['glasses', ['glasses', 'sunglasses'], /眼镜|墨镜|太阳镜|\bglasses\b|sunglasses?/i, 42],
  ['earrings', ['earrings'], /耳饰|耳环|耳钉|耳坠|earrings?/i, 20],
  ['small', ['watch', 'bracelet_bangle', 'ring', 'cufflinks', 'anklet', 'charm'], /手表|腕表|手链|手镯|手饰|戒指|袖扣|\bwatch\b|bracelet|bangle|cufflink|\bring\b/i, 24],
  ['gloves', ['gloves', 'thermal_gloves'], /手套|gloves?/i, 48], ['socks', ['socks', 'legwarmers'], /袜|socks?|legwarmers?/i, 46],
  ['flat', ['scarf_shawl', 'silk_scarf', 'neck_gaiter', 'belt_chain'], /围巾|丝巾|披肩|腰带|腰链|皮带|\bscarf\b|shawl|\bbelt\b|gaiter/i, 92],
];
const MINI_BAG = /迷你|小号|小巧|\bmini(?:ature)?\b|\bmicro\b|小双肩|小背包/i;
const LARGE_BAG = /超大|大号|大容量|oversize[dt]?|\blarge\b/i;
const WIDE_BAG = /宽版|\bwide\b/i;
const OUTDOOR_NAME = /登山|徒步|户外|hiking|trekking|outdoor|\btrail\b|山野|登山包/i;
const VERTICAL_BAG = /竖版|竖款|竖向|立式|vertical/i;
const HORIZONTAL_BAG = /横版|横款|横向|horizontal/i;
const ROLE_ASPECT: Record<CollageRole, number> = { outer: 0.78, top: 0.78, one_piece: 0.7, bottom: 0.68, shoes: 1.6, bag: 1, hat: 1.2, accessory: 1.1, other: 1 };
const BAG_ASPECT: Record<BagFamily, number> = {
  clutch: 1.45, handbag: 1.25, crossbody: 1.15, tote: 0.875, backpack: 0.68, outdoor_backpack: 0.62,
  travel_duffel: 1.65, suitcase: 0.72, shoulder: 1.05, briefcase: 1.3, waist: 1.6, unknown: 1,
};
type Series = readonly (readonly [number, number])[];
const SERIES: Record<'commuter' | 'outdoor' | 'travelV' | 'travelH' | 'width', Series> = {
  commuter: [[1, 50], [6, 62], [12, 76], [18, 92], [24, 100], [30, 106], [45, 126], [60, 140]],
  outdoor: [[1, 50], [12, 76], [20, 110], [22, 114], [24, 118], [25, 119], [30, 134], [45, 146], [60, 158]],
  travelV: [[1, 50], [12, 76], [20, 103], [30, 112], [45, 132], [60, 144], [90, 165]],
  travelH: [[1, 50], [12, 76], [20, 115], [30, 122], [50, 132], [70, 146], [100, 166]],
  width: [[1, 50], [6, 62], [12, 76], [18, 88], [25, 102], [35, 116], [50, 134]],
};
const cloneBox = (box: ImageForegroundBox): ImageForegroundBox => ({
  x: box.x, y: box.y, w: box.w, h: box.h, ...(box.fillRatio !== undefined ? { fillRatio: box.fillRatio } : {}),
});
function normalizedBox(box?: ImageForegroundBox): ImageForegroundBox | undefined {
  if (!box) return undefined;
  const { x, y, w, h, fillRatio } = box;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || x > 1 || y > 1 || w <= 0 || h <= 0 || w > 1 || h > 1) return undefined;
  if (x + w > 1.0001 || y + h > 1.0001) return undefined;
  if (fillRatio !== undefined && (!Number.isFinite(fillRatio) || fillRatio <= 0 || fillRatio > 1)) return undefined;
  const cx = Math.min(1, x), cy = Math.min(1, y), cw = Math.min(w, 1 - cx), ch = Math.min(h, 1 - cy);
  if (!(cw > 0) || !(ch > 0)) return undefined;
  const out: ImageForegroundBox = { x: cx, y: cy, w: cw, h: ch };
  if (fillRatio !== undefined) out.fillRatio = fillRatio;
  return out;
}
function pixelSize(item: LayoutItem): { w: number; h: number } | undefined {
  const pair = [[item.imageWidth, item.imageHeight], [item.width, item.height]]
    .find(([w, h]) => typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0);
  return pair ? { w: pair[0]!, h: pair[1]! } : undefined;
}
interface Geometry { fg: ImageForegroundBox; body: ImageForegroundBox; pixelAspect?: number; frameAspect: number; fgKnown: boolean; }
function buildGeometry(item: LayoutItem, role: CollageRole, flags: string[], family?: BagFamily): Geometry {
  const fg = normalizedBox(item.foregroundBox);
  if (!fg) pushFlag(flags, item.foregroundBox === undefined ? 'unknown-foreground' : 'invalid-foreground');
  const foreground = fg ?? { x: 0, y: 0, w: 1, h: 1 };
  const bodyBox = role === 'bag' ? normalizedBox(item.bodyBox) : undefined;
  if (role === 'bag' && !bodyBox) {
    pushFlag(flags, item.bodyBox === undefined ? 'body-missing' : 'invalid-body');
    pushFlag(flags, 'body-fallback');
    pushFlag(flags, 'handle-included-uncertain');
  }
  const contained = bodyBox && bodyBox.x >= foreground.x - 1e-4 && bodyBox.y >= foreground.y - 1e-4 &&
    bodyBox.x + bodyBox.w <= foreground.x + foreground.w + 1e-4 &&
    bodyBox.y + bodyBox.h <= foreground.y + foreground.h + 1e-4;
  if (bodyBox && !contained) pushFlag(flags, 'body-fallback');
  const body = contained ? bodyBox : cloneBox(foreground);
  const px = pixelSize(item);
  if (!px) pushFlag(flags, [item.imageWidth, item.imageHeight, item.width, item.height].some((v) => v !== undefined) ? 'invalid-dimensions' : 'unknown-dimensions');
  return {
    fg: foreground, body, pixelAspect: px ? px.w / px.h : undefined, fgKnown: Boolean(fg),
    frameAspect: px ? px.w / px.h : (role === 'bag' && family ? BAG_ASPECT[family] : ROLE_ASPECT[role]),
  };
}
function frameFor(reference: number, axis: NaturalAxis, body: ImageForegroundBox, aspect: number): { frameW: number; frameH: number } {
  if (axis === 'height') { const h = reference / body.h; return { frameW: h * aspect, frameH: h }; }
  const w = reference / body.w; return { frameW: w, frameH: w / aspect };
}
const longEdgeAxis = (g: Geometry): NaturalAxis => g.pixelAspect !== undefined && g.pixelAspect * (g.fg.w / g.fg.h) < 1 ? 'height' : 'width';
function measurementsFor(item: LayoutItem, flags: string[]): GarmentMeasurements | undefined {
  if (item.measurements === undefined || item.measurements === null) return undefined;
  const parsed = usableGarmentMeasurements(item.measurements);
  if (!parsed) pushFlag(flags, 'invalid-measurements');
  return parsed;
}
function flagUnmatched(m: GarmentMeasurements | undefined, flags: string[]): void {
  if (m) pushFlag(flags, 'unmatched-measurement');
}
function axesConflict(a: number, b: number): boolean {
  return a > 0 && b > 0 && Number.isFinite(a) && Number.isFinite(b) && Math.max(a, b) / Math.min(a, b) - 1 > CONFLICT_LIMIT + 1e-9;
}
interface CoreScale { axis: NaturalAxis; reference: number; source: NaturalSource; bagMode?: NaturalBagMode; }
function pairedSoleFraction(item: LayoutItem, geom: Geometry): number | undefined {
  const mask = item.alphaMask;
  if (!mask || !geom.pixelAspect || !mask.size || mask.size > 128) return;
  const { size, data, box } = mask;
  const aspect = geom.pixelAspect;
  if (data.length !== size * size) return;
  const runs: Array<{ left: number; right: number; height: number }> = [];
  let current: typeof runs[number] | undefined;
  for (let y = 0; y < size; y++) {
    let l = size, r = 0;
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) { l = Math.min(l, x); r = Math.max(r, x + 1); }
    }
    if (l >= r) { current = undefined; continue; }
    if (!current) { current = { left: l, right: r, height: 0 }; runs.push(current); }
    current.left = Math.min(current.left, l);
    current.right = Math.max(current.right, r);
    current.height++;
  }
  if (runs.length !== 2) return;
  const spans = runs.map(row => (row.right - row.left) * (box?.w ?? 1) / size);
  if (Math.max(...spans) / Math.min(...spans) > 1.08 || runs.some((r, i) =>
      r.height < 3 || spans[i] * aspect < 1.45 * r.height * (box?.h ?? 1) / size)) return;
  return Math.min(1, Math.max(...spans) / geom.fg.w);
}

function resolveGarment(item: LayoutItem, role: Exclude<CollageRole, 'bag'>, m: GarmentMeasurements | undefined, geom: Geometry, flags: string[]): CoreScale {
  const sub = (item.subcategory ?? '').toLowerCase(), name = item.name ?? '', d = m?.dimensionsCm ?? {};
  const cueName = name.replace(/中长(?:款|版|裙)?/g, '');
  const rawLong = R.long.test(cueName), rawShort = R.short.test(cueName), cueConflict = rawLong && rawShort;
  if (cueConflict) pushFlag(flags, 'length-cue-conflict');
  const long = rawLong && !cueConflict, short = rawShort && !cueConflict;

  if (role === 'outer' || role === 'top') {
    if (R.wideSleeve.test(name) || sub === 'wide_sleeve') pushFlag(flags, 'wide-sleeves');
    if (d.garmentLength !== undefined) return scale('height', d.garmentLength * PX_PER_CM, 'E1');
    flagUnmatched(m, flags);
    const knownOuter = OUTER_SUBS.has(sub) && !KNIT_SUBS.has(sub), knownKnit = KNIT_SUBS.has(sub), knownInner = INNER_SUBS.has(sub);
    const knit = knownKnit || (!knownOuter && !knownInner && (R.knit.test(name) || sub === 'wide_sleeve'));
    const inner = knownInner || (!knit && !knownOuter && R.inner.test(name));
    if (knit) return scale('height', 142, knownKnit ? 'E4' : 'E3');
    if (role === 'outer' || knownOuter || (!inner && !sub && R.outer.test(name))) {
      if (short) return scale('height', 130, 'E3');
      if (long) return scale('height', 190, 'E3');
      if (LONG_OUTER_SUBS.has(sub)) return scale('height', 190, 'E4');
      return scale('height', 160, knownOuter ? 'E4' : R.outer.test(name) ? 'E3' : 'E4');
    }
    if (inner) return short ? scale('height', 102, 'E3') : scale('height', 122, knownInner ? 'E4' : 'E3');
    return short ? scale('height', 102, 'E3') : scale('height', 142, 'E4');
  }
  if (role === 'one_piece') {
    if (d.garmentLength !== undefined) return scale('height', d.garmentLength * PX_PER_CM, 'E1');
    flagUnmatched(m, flags);
    if (short) return scale('height', 148, 'E3');
    if (long) return scale('height', 190, 'E3');
    if (sub === 'formal_gown') return scale('height', 190, 'E4');
    if (sub === 'romper' || sub === 'swimsuit') return scale('height', 148, 'E4');
    return scale('height', 182, 'E4');
  }
  if (role === 'bottom') {
    const isSkirt = item.category === 'skirts' || SKIRT_SUBS.has(sub) || /裙裤/.test(name)
      || (item.category !== 'pants' && /裙/.test(name) && !/裤/.test(name));
    if (isSkirt) {
      if (d.skirtLength !== undefined) return scale('height', d.skirtLength * PX_PER_CM, 'E1');
      flagUnmatched(m, flags);
      const rawShortSkirt = R.shortSkirt.test(cueName) || R.short.test(cueName), rawLongSkirt = R.longSkirt.test(cueName) || R.long.test(cueName);
      if (rawShortSkirt && rawLongSkirt) pushFlag(flags, 'length-cue-conflict');
      if (rawShortSkirt && !rawLongSkirt) return scale('height', 96, 'E3');
      if (R.midSkirt.test(name)) return scale('height', 152, 'E3');
      if (rawLongSkirt && !rawShortSkirt) return scale('height', 185, 'E3');
      if (sub === 'tutu_skirt') return scale('height', 96, 'E4');
      return scale('height', 152, 'E4');
    }
    if (d.pantsOutseam !== undefined) return scale('height', d.pantsOutseam * PX_PER_CM, 'E1');
    flagUnmatched(m, flags);
    const shortsSub = sub.includes('shorts') || sub === 'swim_trunks';
    if (shortsSub || R.shorts.test(name)) return scale('height', 108, shortsSub ? 'E4' : 'E3');
    if (LEGGING_SUBS.has(sub) || R.legging.test(name)) return scale('height', 178, LEGGING_SUBS.has(sub) ? 'E4' : 'E3');
    return scale('height', 182, 'E4');
  }
  if (role === 'shoes') {
    const shoeText = `${name} ${item.notes ?? ''}`;
    const singleOnly = R.onlyOneShoe.test(shoeText), pairCue = R.pairShoe.test(shoeText);
    const singleCue = singleOnly || (R.singleShoe.test(shoeText) && !pairCue);
    const tallCue = R.tallBoot.test(shoeText), shortCue = R.shortBoot.test(shoeText);
    if (tallCue && shortCue) pushFlag(flags, 'boot-cue-conflict');
    const kind = tallCue && !shortCue ? 'tall' : shortCue && !tallCue ? 'short' : TALL_BOOT_SUBS.has(sub) ? 'tall' : SHORT_BOOT_SUBS.has(sub) ? 'short' : 'shoe';
    const outsole = d.shoeOutsoleLength;
    if (m && outsole === undefined) flagUnmatched(m, flags);
    if (kind === 'tall') {
      if (outsole !== undefined) pushFlag(flags, 'outsole-scope-unclear');
      if (d.bootShaftHeight !== undefined || d.heelHeight !== undefined) pushFlag(flags, 'partial-measurement');
      return scale('height', 124, TALL_BOOT_SUBS.has(sub) && !tallCue ? 'E4' : tallCue && !TALL_BOOT_SUBS.has(sub) ? 'E3' : 'E4');
    }
    if (kind === 'short') {
      if (singleOnly && outsole !== undefined) return scale('width', outsole * PX_PER_CM, 'E1');
      if (outsole !== undefined) pushFlag(flags, 'outsole-scope-unclear');
      if (d.bootShaftHeight !== undefined || d.heelHeight !== undefined) pushFlag(flags, 'partial-measurement');
      return scale('width', 82, SHORT_BOOT_SUBS.has(sub) ? 'E4' : 'E3');
    }
    if (singleCue) return scale('width', outsole !== undefined ? outsole * PX_PER_CM : 72, outsole !== undefined ? 'E1' : 'E3');
    if (outsole !== undefined) pushFlag(flags, 'outsole-scope-unclear');
    return scale('width', 92, 'E4');
  }
  if (role === 'hat') {
    flagUnmatched(m, flags);
    if (R.wideBrim.test(name) || WIDE_HAT_SUBS.has(sub)) return scale('width', 84, WIDE_HAT_SUBS.has(sub) ? 'E4' : 'E3');
    return scale('width', 64, sub ? 'E4' : R.hat.test(name) ? 'E3' : 'E4');
  }
  if (role === 'accessory') {
    const group = ACC_GROUPS.find(([, subs]) => subs.includes(sub)) ?? ACC_GROUPS.find(([, , re]) => re.test(name));
    const kind = group?.[0] ?? 'generic';
    const length = d.accessoryLength, width = d.accessoryWidth;
    let conflicted = false;
    if (length !== undefined && width !== undefined && width > 0 && geom.fgKnown && geom.pixelAspect !== undefined
      && axesConflict(length / width, geom.pixelAspect * (geom.fg.w / geom.fg.h))) {
      pushFlag(flags, 'axis-conflict'); pushFlag(flags, 'downgraded'); conflicted = true;
    }
    if (kind === 'glasses') {
      if (width !== undefined && !conflicted) return scale('width', width * PX_PER_CM, 'E1');
      if (!conflicted) flagUnmatched(m, flags);
      return scale('width', 42, ['glasses', 'sunglasses'].includes(sub) ? 'E4' : 'E3');
    }
    const axis = longEdgeAxis(geom);
    const spread = /平铺|展平|展开|摊开|straightened|laid flat/i.test([name, item.notes, m?.source.notes].join(' '));
    const closed = /周长|围度|腕围|内围|闭环|circumference/i.test([name, item.notes, m?.source.notes].join(' '));
    if (length !== undefined && !conflicted && !closed && spread)
      return scale(axis, length * PX_PER_CM, 'E1');
    if (!conflicted) flagUnmatched(m, flags);
    const ref = group?.[3] ?? (R.smallAcc.test(name) ? 28 : 72);
    const src: NaturalSource = group ? (group[1].includes(sub) ? 'E4' : 'E3') : R.smallAcc.test(name) ? 'E3' : 'E4';
    return scale(axis, ref, src);
  }
  flagUnmatched(m, flags);
  return scale(longEdgeAxis(geom), R.smallAcc.test(name) ? 28 : 72, R.smallAcc.test(name) ? 'E3' : 'E5');
}
function bagFamilyInfo(item: LayoutItem): { family: BagFamily; wide: boolean } {
  const sub = (item.subcategory ?? '').toLowerCase(), name = item.name ?? '', raw = familyForItem(item as BagLayoutItem);
  const outdoorName = OUTDOOR_NAME.test(name) || sub === 'hiking_backpack';
  const wideName = WIDE_BAG.test(name) && !outdoorName;
  const family: BagFamily = raw === 'outdoor_backpack' && ['backpack', 'daypack', ''].includes(sub) && wideName ? 'backpack' : raw;
  return { family, wide: wideName && family === 'backpack' };
}
function bagGeneric(item: LayoutItem, family: BagFamily): boolean {
  const sub = (item.subcategory ?? '').toLowerCase(), name = (item.name ?? '').trim();
  return family === 'unknown'
    || (family === 'handbag' && ['fashion_bag', 'canvas_bag', 'other_bags', ''].includes(sub) && (!name || /^(?:包|包包|bag|手袋|手提包)$/i.test(name)));
}
function bagShapeAspect(family: BagFamily, w: number | undefined, h: number | undefined, geom: Geometry): number {
  if (w !== undefined && h !== undefined && h > 0) return w / h;
  return geom.pixelAspect !== undefined ? geom.pixelAspect * (geom.body.w / geom.body.h) : BAG_ASPECT[family];
}
function bagHorizontal(name: string, shapeAspect: number): boolean {
  return VERTICAL_BAG.test(name) ? false : HORIZONTAL_BAG.test(name) ? true : shapeAspect > 1.15;
}
function bagPreferredAxis(family: BagFamily, horizontal: boolean, w: number | undefined, h: number | undefined, geom: Geometry): NaturalAxis {
  if (family === 'travel_duffel' || family === 'suitcase') return horizontal ? 'width' : 'height';
  if (family === 'backpack' || family === 'outdoor_backpack') return 'height';
  if (family === 'unknown') {
    if (w !== undefined && h !== undefined) return w >= h ? 'width' : 'height';
    if (geom.pixelAspect !== undefined && geom.pixelAspect * (geom.body.w / geom.body.h) < 0.95) return 'height';
  }
  return 'width';
}
function bagFallbackMode(family: BagFamily, wide: boolean, capacity: number | undefined, mini: boolean, large: boolean, generic: boolean): NaturalBagMode {
  const travel = family === 'outdoor_backpack' || family === 'travel_duffel' || family === 'suitcase';
  if (capacity !== undefined) {
    if (capacity <= 12) return 'accessory';
    if ((travel || wide) && capacity >= 20) return 'dedicated';
    if ((family === 'tote' || family === 'handbag' || family === 'briefcase' || family === 'shoulder') && capacity >= 25) return 'dedicated';
    if (family === 'backpack' && capacity >= 30) return 'dedicated';
    return 'adaptive';
  }
  if (mini) return 'accessory';
  if (large || travel) return 'dedicated';
  if (generic) return 'adaptive';
  if (family === 'backpack' || family === 'tote' || family === 'shoulder' || family === 'briefcase') return 'adaptive';
  if (family === 'clutch' || family === 'crossbody' || family === 'waist' || family === 'handbag') return 'accessory';
  return 'adaptive';
}
function capacitySpec(family: BagFamily, wide: boolean, horizontal: boolean): { series: Series; axis: NaturalAxis } {
  if (family === 'backpack') return wide ? { series: SERIES.travelV, axis: 'height' } : { series: SERIES.commuter, axis: 'height' };
  if (family === 'outdoor_backpack') return { series: SERIES.outdoor, axis: 'height' };
  if (family === 'travel_duffel' || family === 'suitcase') return horizontal ? { series: SERIES.travelH, axis: 'width' } : { series: SERIES.travelV, axis: 'height' };
  return { series: SERIES.width, axis: 'width' };
}
function interpolate(series: Series, value: number): { value: number; outside: boolean } {
  const first = series[0]!, last = series[series.length - 1]!;
  if (value < first[0]) return { value: first[1], outside: true };
  if (value > last[0]) return { value: last[1], outside: true };
  for (let i = 0; i < series.length - 1; i += 1) {
    const a = series[i]!, b = series[i + 1]!;
    if (value <= b[0]) return { value: a[1] + ((value - a[0]) / (b[0] - a[0])) * (b[1] - a[1]), outside: false };
  }
  return { value: last[1], outside: false };
}
function parseBagCapacity(item: LayoutItem, flags: string[]): number | undefined {
  const value = parseExplicitCapacityLiters(item as BagLayoutItem);
  if (value !== undefined) return value;
  const notes = [item.name, item.notes, usableGarmentMeasurements(item.measurements)?.source.notes];
  if (notes.some((t) => typeof t === 'string' && /(?:^|[^0-9A-Za-z])\d{1,3}(?:\.\d{1,2})?\s*(?:l|升)(?![A-Za-z0-9])/i.test(t))) pushFlag(flags, 'capacity-unverified');
  return undefined;
}
function resolveBagFallback(
  family: BagFamily, wide: boolean, horizontal: boolean, geom: Geometry, flags: string[],
  capacity: number | undefined, mini: boolean, large: boolean, generic: boolean,
): CoreScale {
  const mode = bagFallbackMode(family, wide, capacity, mini, large, generic);
  if (capacity !== undefined) {
    if (family === 'unknown' || family === 'handbag') pushFlag(flags, 'capacity-low-confidence');
    const spec = capacitySpec(family, wide, horizontal), point = interpolate(spec.series, capacity);
    if (point.outside) pushFlag(flags, 'capacity-outside-calibration');
    return scale(spec.axis, round2(point.value), 'E3', mode);
  }
  if (mini) return scale(family === 'backpack' || family === 'outdoor_backpack' ? 'height' : 'width', family === 'backpack' || family === 'outdoor_backpack' ? 66 : family === 'crossbody' ? 65 : 60, 'E3', 'accessory');
  if (wide) { pushFlag(flags, 'travel-priority'); return scale('height', 112, 'E3', 'adaptive'); }
  if (large) {
    if (family === 'backpack') return scale('height', 112, 'E3', 'dedicated');
    if (family === 'outdoor_backpack') return scale('height', 134, 'E3', 'dedicated');
    if (family === 'travel_duffel' || family === 'suitcase') return scale(horizontal ? 'width' : 'height', horizontal ? 130 : 132, 'E3', 'dedicated');
    return scale('width', 110, 'E3', 'dedicated');
  }
  if (generic) return scale(bagPreferredAxis(family, horizontal, undefined, undefined, geom), 84, 'E4', 'adaptive');
  if (family === 'backpack') return scale('height', 96, 'E4', mode);
  if (family === 'outdoor_backpack') return scale('height', 114, 'E4', mode);
  if (family === 'travel_duffel' || family === 'suitcase') return scale(horizontal ? 'width' : 'height', horizontal ? 130 : 132, 'E4', mode);
  const defaults: Partial<Record<BagFamily, readonly [number, NaturalSource]>> = {
    tote: [90, 'E4'], shoulder: [85, 'E4'], briefcase: [90, 'E4'], crossbody: [65, 'E4'],
    handbag: [60, 'E4'], clutch: [60, 'E4'], waist: [60, 'E4'],
  };
  const d = defaults[family];
  return d ? scale('width', d[0], d[1], mode) : scale(bagPreferredAxis(family, horizontal, undefined, undefined, geom), 84, 'E4', mode);
}
function resolveBagNatural(item: LayoutItem, geom: Geometry, flags: string[], m: GarmentMeasurements | undefined, family: BagFamily, wide: boolean): CoreScale {
  const name = item.name ?? '', d = m?.dimensionsCm ?? {}, w = d.bagWidth;
  const scope = [item.notes, m?.source.notes].join(' ');
  const includesHandle = /(?:含|连同|包括)(?:提手|手柄|把手)|(?:提手|手柄)在内|including handles?/i
    .test(scope.replace(/(?:不含|不包括|未含)(提手|手柄|把手)/g, ''));
  const totalHeight = includesHandle && d.bagHeight !== undefined;
  const h = totalHeight ? d.bagHeight! * geom.body.h / geom.fg.h : d.bagHeight;
  if (totalHeight) pushFlag(flags, 'height-includes-handle');
  const shape = bagShapeAspect(family, w, h, geom), horizontal = bagHorizontal(name, shape), generic = bagGeneric(item, family);
  let conflicted = false;
  if (w !== undefined && h !== undefined && h > 0 && geom.pixelAspect !== undefined && axesConflict(w / h, geom.pixelAspect * (geom.body.w / geom.body.h))) {
    pushFlag(flags, 'axis-conflict');
    // Depth visible on an oblique view widens the projection. A measured
    // height remains usable on an upright body with a verifiable depth range.
    const projected = geom.pixelAspect * (geom.body.w / geom.body.h) * h;
    const vertical = (family === 'backpack' || family === 'outdoor_backpack' || family === 'suitcase')
      && geom.body !== geom.fg && !!item.bodyBox && !flags.includes('body-fallback') && h > w;
    if (vertical && d.bagDepth !== undefined && projected > w && projected <= w + d.bagDepth) {
      pushFlag(flags, 'width-includes-projection');
    } else {
      pushFlag(flags, 'downgraded');
      conflicted = true;
    }
  }
  if (m && w === undefined && h === undefined) flagUnmatched(m, flags);
  let measAxis: NaturalAxis | undefined, measR: number | undefined, measMode: NaturalBagMode | undefined;
  if ((w !== undefined || h !== undefined) && !conflicted) {
    const both = w !== undefined && h !== undefined;
    measAxis = both ? bagPreferredAxis(family, horizontal, w, h, geom) : w !== undefined ? 'width' : 'height';
    measR = (measAxis === 'width' ? w! : h!) * PX_PER_CM;
    const canonical = bagPreferredAxis(family, horizontal, undefined, undefined, geom);
    const measuredAspect = geom.pixelAspect && item.bodyBox && !flags.includes('body-fallback')
      ? geom.pixelAspect * geom.body.w / geom.body.h : undefined;
    const reliableLong = both || (measuredAspect !== undefined
      ? (measAxis === 'width' ? measuredAspect >= 1 : measuredAspect <= 1)
      : (family !== 'unknown' && canonical === measAxis));
    const longest = both ? Math.max(w!, h!) : reliableLong ? (w ?? h)! : undefined;
    const travelish = family === 'outdoor_backpack' || family === 'travel_duffel' || family === 'suitcase' || wide;
    if ((w !== undefined && w >= 42) || (h !== undefined && h >= 45) || (travelish && reliableLong && longest! >= 38)) measMode = 'dedicated';
    else if (reliableLong && longest! <= 32) measMode = 'accessory';
    else if (reliableLong) measMode = 'adaptive';
  }
  const measuredSource = (totalHeight && measAxis === 'height') ||
    measAxis !== bagPreferredAxis(family, horizontal, w, h, geom) ? 'E2' : 'E1';
  if (measAxis !== undefined && measR !== undefined && measMode) return scale(measAxis, measR, measuredSource, measMode);
  const capacity = parseBagCapacity(item, flags), mini = MINI_BAG.test(name), large = LARGE_BAG.test(name);
  if (measAxis !== undefined && measR !== undefined) {
    return scale(measAxis, measR, measuredSource, bagFallbackMode(family, wide, capacity, mini, large, generic));
  }
  return resolveBagFallback(family, wide, horizontal, geom, flags, capacity, mini, large, generic);
}

export function resolveNatural(item: LayoutItem, role: CollageRole): NaturalItem {
  const flags: string[] = [];
  const info = role === 'bag' ? bagFamilyInfo(item) : undefined;
  const geom = buildGeometry(item, role, flags, info?.family);
  const evidence = measurementsFor(item, flags);
  const unsuitable = /侧拍|折起|折叠展示|源图已裁切|上身照|遮挡严重|side view|folded up/i.test(item.notes ?? '');
  if (unsuitable) pushFlag(flags, 'axis-uncertain');
  const m = unsuitable ? undefined : evidence;
  const core = role === 'bag' ? resolveBagNatural(item, geom, flags, m, info!.family, info!.wide) : resolveGarment(item, role, m, geom, flags);
  // R is a single outsole in this case; estimate its endpoints only when two
  // separated horizontal views agree. Other pairs keep the whole-pair prior.
  const sole = role === 'shoes' && core.axis === 'width' && m?.dimensionsCm.shoeOutsoleLength;
  const fraction = sole && flags.includes('outsole-scope-unclear') ? pairedSoleFraction(item, geom) : undefined;
  if (sole && fraction) {
    core.reference = sole * PX_PER_CM;
    core.source = 'E2';
    flags.splice(flags.indexOf('outsole-scope-unclear'), 1, 'paired-outsole');
  }
  const frame = frameFor(core.reference / (fraction ?? 1), core.axis, geom.body, geom.frameAspect);
  const out: NaturalItem = {
    axis: core.axis, reference: core.reference, source: core.source,
    frameW: frame.frameW, frameH: frame.frameH,
    foreground: cloneBox(geom.fg), body: cloneBox(geom.body), flags,
  };
  if (role === 'bag' && core.bagMode) out.bagMode = core.bagMode;
  return out;
}

const ROLE_TIER: Record<string, number> = { shell: 0, outer: 1, mid: 2, base: 3 };
const UPPER_RANK: Record<string, number> = {
  hardshell: 0, raincoat: 0, wind_shell: 0, softshell: 0.02, overcoat: 0.08, trench_coat: 0.08, down_jacket: 0.1, fur: 0.12, cape: 0.12, insulated_jacket: 0.14, padded_fleece: 0.16,
  suit_jacket: 0.2, blazer: 0.2, leather_jacket: 0.22, denim_jacket: 0.23, baseball_jacket: 0.24, bomber_jacket: 0.25, jacket: 0.26,
  down_vest: 0.28, vest: 0.3, knit_vest: 0.32, fleece_jacket: 0.35, cardigan: 0.38, sweater_knit: 0.4, hoodie_sweatshirt: 0.42,
  shirt: 0.5, shirt_oxford: 0.5, shirt_dress: 0.5, shirt_flannel: 0.5, shirt_linen: 0.5, blouse: 0.52, knit_turtleneck: 0.54,
  t_shirt: 0.7, polo: 0.72, sports_top: 0.74, camisole: 0.76, tank_top: 0.78, tube_top: 0.8, base_layer: 0.85,
};
const validOrder = (item: LayoutItem): number | undefined => {
  const v = item.layerOrder;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 9 ? v : undefined;
};
function upperRank(item: LayoutItem): number {
  const sub = (item.subcategory ?? '').toLowerCase(), known = UPPER_RANK[sub], name = item.name ?? '';
  if (known !== undefined) return known;
  return R.outer.test(name) ? 0.2 : R.knit.test(name) ? 0.42 : R.inner.test(name) ? 0.78 : 0.55;
}
function lowerRank(item: LayoutItem): number {
  const sub = (item.subcategory ?? '').toLowerCase(), name = item.name ?? '';
  if (LEGGING_SUBS.has(sub) || R.legging.test(name)) return 0.85;
  if (item.category === 'skirts' || SKIRT_SUBS.has(sub) || /裙裤/.test(name) || (item.category !== 'pants' && /裙/.test(name) && !/裤/.test(name))) return 0.1;
  if (sub.includes('shorts') || sub === 'swim_trunks' || R.shorts.test(name)) return 0.5;
  return sub || item.category === 'pants' ? 0.35 : 0.55;
}
interface Semantics { tier: number; rank: number; }
function semantics(item: LayoutItem, zone: 'upper' | 'lower'): Semantics {
  const rank = zone === 'upper' ? upperRank(item) : lowerRank(item);
  const role = item.layerRole;
  const tier = role && ROLE_TIER[role] !== undefined ? ROLE_TIER[role]!
    : zone === 'upper' ? (rank < 0.34 ? 1 : rank < 0.65 ? 2 : 3) : (rank < 0.25 ? 1 : rank < 0.65 ? 2 : 3);
  return { tier, rank };
}

/** A numeric order is a partial order, not a height or a semantic rank.
 * Keep explicit unequal pairs, all explicit zeroes before unnumbered items,
 * and use role/category/identity only among currently unconstrained choices.
 */
export function orderLayers(items: readonly LayoutItem[], zone: 'upper' | 'lower'): number[] {
  const order = items.map(validOrder);
  const sem = items.map(item => semantics(item, zone));
  const pending = items.map((_, i) => i);
  const result: number[] = [];
  const prefer = (a: number, b: number) => {
    const ia = items[a].id ?? '', ib = items[b].id ?? '';
    return sem[a].tier - sem[b].tier || sem[a].rank - sem[b].rank ||
      (ia < ib ? -1 : ia > ib ? 1 : a - b);
  };
  pending.sort(prefer);
  while (pending.length) {
    let first = Infinity;
    for (const i of pending) first = Math.min(first, order[i] ?? Infinity);
    // The minimum numbered tier has no incoming edge. Missing orders are
    // free as soon as all known outermost items have been emitted.
    const k = pending.findIndex(i => order[i] === first || (order[i] === undefined && first !== 0));
    result.push(pending.splice(k, 1)[0]);
  }
  return result;
}
