import type { ImageRef } from '../contract';
import { measurementFrameScale } from './measurements';

export type CollageRole =
  | 'outer'
  | 'one_piece'
  | 'top'
  | 'bottom'
  | 'shoes'
  | 'bag'
  | 'hat'
  | 'accessory'
  | 'other';

export type CollageEmphasis = 'hero' | 'secondary' | 'accent';

export const COLLAGE_ASPECT_RATIO = 1.6;

interface CollageSlotTemplate {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  prefer: CollageRole[];
  emphasis: CollageEmphasis;
}

export interface CollagePlacement {
  itemIndex: number;
  slotIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  z: number;
  role: CollageRole;
  emphasis: CollageEmphasis;
}

const OUTER_TOP_SUBCATEGORIES = new Set([
  'overcoat',
  'trench_coat',
  'down_jacket',
  'padded_fleece',
  'suit_jacket',
  'denim_jacket',
  'baseball_jacket',
  'jacket',
  'leather_jacket',
  'fur',
  'cape', 'hardshell', 'softshell', 'wind_shell', 'down_vest', 'insulated_jacket', 'raincoat','blazer','bomber_jacket',
]);

export function roleForCategory(category?: string, subcategory?: string): CollageRole {
  switch (category) {
    case 'tops':
      return subcategory && OUTER_TOP_SUBCATEGORIES.has(subcategory) ? 'outer' : 'top';
    case 'one_piece':
      return 'one_piece';
    case 'pants':
    case 'skirts':
      return 'bottom';
    case 'shoes':
      return 'shoes';
    case 'bags':
      return 'bag';
    case 'hats':
      return 'hat';
    case 'jewelry':
    case 'accessories':
      return 'accessory';
    default:
      return 'other';
  }
}

const SHELL_OUTERWEAR = new Set(['overcoat', 'trench_coat', 'down_jacket', 'padded_fleece', 'fur', 'cape','hardshell','softshell','wind_shell','insulated_jacket','raincoat','down_vest']);
const MID_LAYERS = new Set(['sweater_knit', 'hoodie_sweatshirt', 'vest','fleece_jacket','cardigan','knit_turtleneck','knit_vest']);

/** Select the appropriate visible upper-garment anchor for jewelry: a coat
 * before a jacket or inner top. This does NOT dictate the collage z-index.
 */
function anchorPriority(role: CollageRole, subcategory?: string): number {
  if (role === 'outer') return subcategory && SHELL_OUTERWEAR.has(subcategory) ? 40 : 30;
  if (role === 'top') return subcategory && MID_LAYERS.has(subcategory) ? 20 : 10;
  if (role === 'bottom') return 5;
  if (role === 'one_piece') return 10;
  if (role === 'other') return 15;
  return 50;
}

/**
 * 16:10主题纸面上的透明单品叠放布局，坐标均为画布百分比。
 * 槽位决定构图，平铺面积独立决定前后：大件打底、小件置前，同时控制遮挡。
 * 同角色替换时位置保持稳定。
 */
type LayoutItem = { category?: string; subcategory?: string; name?: string; measurements?:unknown };

export function buildCollageLayout(
  items: LayoutItem[],
): CollagePlacement[] {
  const count = items.length;
  if (count === 0) return [];

  const roles = items.map((item) => roleForCategory(item.category, item.subcategory));
  const templates = templatesForCount(count, roles);
  const used = new Array<boolean>(count).fill(false);
  const placements = new Array<CollagePlacement>(count);

  templates.forEach((slot, slotIndex) => {
    let picked = -1;
    for (const role of slot.prefer) {
      const found = roles.findIndex((candidate, idx) => !used[idx] && candidate === role);
      if (found !== -1) {
        picked = found;
        break;
      }
    }
    if (picked === -1) {
      picked = used.findIndex((flag) => !flag);
    }
    if (picked === -1) return;
    used[picked] = true;
    placements[picked] = {
      itemIndex: picked,
      slotIndex,
      x: round2(slot.x),
      y: round2(slot.y),
      w: round2(slot.w),
      h: round2(slot.h),
      rot: round2(slot.rot),
      z: slot.z,
      role: roles[picked],
      emphasis: slot.emphasis,
    };
  });

  fitGarmentFrames(items, placements);
  if(count>1) for(const p of placements.filter(p=>['outer','top','one_piece','bottom'].includes(p.role))) {
    // Length references are category-specific, limited to a small adjustment
    // of the approved frame. Preserve its center and intrinsic image ratio.
    applyMeasurementScale(p,items[p.itemIndex]);
  }
  placeSemanticAccessories(items, placements);
  // The approved shoe adjustment is linear (not image manipulation): keep
  // the same center, decrease width/height by 12%, and leave hit zones intact.
  if (count > 1) for (const shoe of placements.filter(p => p.role === 'shoes')) {
    const w = round2(shoe.w * .88), h = round2(shoe.h * .88);
    Object.assign(shoe, bounded(shoe.x + (shoe.w - w) / 2, shoe.y + (shoe.h - h) / 2, w, h));
  }
  if(count>1) for(const p of placements.filter(p=>p.role==='shoes'||p.role==='bag'))
    applyMeasurementScale(p,items[p.itemIndex]);
  // Ensure the actual rotated border box fits the 16:10 board, not just
  // the axis-aligned template. Real image aspect ratios still use contain.
  placements.forEach(p=>fitRotatedFrame(p));

  // This is a fashion flat lay, not simulated wearing. Large silhouettes
  // remain at the back; smaller pieces come forward so a coat cannot swallow
  // the inner top or jewelry. Independent size/position preserve the layout.
  [...placements].sort((a, b) => b.w * b.h - a.w * a.h || a.z - b.z)
    .forEach((placement, index) => { placement.z = index + 1; });

  return placements;
}

type AccessoryAnchor = 'ear' | 'neck' | 'wrist' | 'head' | 'waist' | 'chest' | 'shoes' | 'bag';
type Rect = Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>;
const SUBCATEGORY_ANCHOR: Record<string, AccessoryAnchor> = {
  earrings: 'ear', necklace: 'neck', bracelet_bangle: 'wrist', ring: 'wrist',
  watch: 'wrist', gloves: 'wrist', hair_accessory: 'head', glasses: 'head',
  brooch: 'chest', tie: 'neck', scarf: 'neck', scarf_shawl: 'neck', silk_scarf: 'neck',
  belt_chain: 'waist', socks: 'shoes',
};

function accessoryAnchor(item: LayoutItem, role: CollageRole): AccessoryAnchor | null {
  if (role === 'hat') return 'head';
  if (role === 'shoes' || role === 'bag') return role;
  if (role !== 'accessory') return null;
  if (item.subcategory && SUBCATEGORY_ANCHOR[item.subcategory]) return SUBCATEGORY_ANCHOR[item.subcategory];
  // Backward-compatible fallback for uncategorized records; never reclassify
  // genuine tops or invent a jewelry member from a color or generic note.
  const name = item.name ?? '';
  if (/耳饰|耳环|耳钉|耳坠|earrings?/i.test(name)) return 'ear';
  if (/手链|手镯|手饰|腕表|手表|戒指|手套|bracelet|bangle|wristwatch|watch\b|gloves?|\bring\b/i.test(name)) return 'wrist';
  if (/项链|颈链|围巾|丝巾|领带|披肩|necklace|scarf|shawl|necktie/i.test(name)) return 'neck';
  if (/发饰|发夹|眼镜|hairpin|hair clip|glasses/i.test(name)) return 'head';
  if (/腰带|腰链|belt/i.test(name)) return 'waist';
  if (/胸针|brooch/i.test(name)) return 'chest';
  return null;
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const bounded = (x: number, y: number, w: number, h: number): Rect => ({
  x: round2(Math.min(99 - w, Math.max(1, x))),
  y: round2(Math.min(99 - h, Math.max(1, y))),
  w, h,
});

function applyMeasurementScale(p:CollagePlacement,item:LayoutItem) {
  const scale=measurementFrameScale(item);
  if(scale===1)return;
  const w=round2(p.w*scale),h=round2(p.h*scale);
  Object.assign(p,bounded(p.x+(p.w-w)/2,p.y+(p.h-h)/2,w,h));
}

const SHORT_TOPS = new Set(['t_shirt','polo','camisole','tank_top','tube_top']);
const EXPLICIT_LONG = /长款|长裙|及踝|拖地|长风衣|\bmaxi\b|\blong(?:[- ](?:line|coat|dress|skirt))?\b/i;
const EXPLICIT_SHORT = /短款|短裙|迷你裙|露脐|\bmini\b|\bcrop(?:ped)?\b/i;

/** Frame proportions are a semantic size hint, never a resize of the file.
 * Preserve ordinary approved slots. Only atypical lengths / wrongly large
 * accessory slots get adjusted; actual pixels retain intrinsic aspect ratio.
 */
function fitGarmentFrames(items: LayoutItem[], placements: CollagePlacement[]): void {
  if (placements.length <= 1) return;
  const mainCount=placements.filter(p=>['outer','top','one_piece','bottom'].includes(p.role)).length;
  for (const p of placements) {
    const item=items[p.itemIndex],sub=item.subcategory??'',name=item.name??'';
    const isShort=EXPLICIT_SHORT.test(name),isLong=EXPLICIT_LONG.test(name);
    let w=p.w,h=p.h;
    if (p.role==='outer') {
      const long=(!isShort && (SHELL_OUTERWEAR.has(sub)||isLong));
      if(long && mainCount<=3 && p.emphasis!=='accent') h=Math.max(h,85);
      if(!long) h=Math.min(h,79);
    } else if(p.role==='one_piece') {
      if(isShort) h=Math.min(h,75);
      else if(mainCount<=3) h=Math.max(h,85);
    } else if(p.role==='top') {
      h=Math.min(h, SHORT_TOPS.has(sub)||isShort ? 69 : 78);
    } else if(p.role==='bottom') {
      if(item.category==='pants' && (sub.includes('shorts') || /短裤|热裤/.test(name))) {
        h=Math.min(h,52);
      } else if(item.category==='skirts') {
        if(isShort) h=Math.min(h,53);
        else if(isLong&&mainCount<=3) h=Math.max(h,80);
        else h=Math.min(h,76);
      } else if(mainCount<=3 && p.emphasis!=='accent') {
        h=Math.max(h,68);
      }
    } else if(p.role==='other') {
      // Unknown/legacy category must not escape the card or become an
      // enormous overlay. It is still present and can be opened.
      w=Math.min(w,43);h=Math.min(h,72);
    } else if(mainCount===0 || (p.role==='accessory' && !accessoryAnchor(item,p.role))) {
      // Accessory-only outfits have no torso anchor; a balanced modest frame
      // keeps all real items legible, with nothing invented.
      const caps=p.role==='bag'?[34,54]:p.role==='hat'?[31,32]:p.role==='shoes'?[40,32]:[22,31];
      w=Math.min(w,caps[0]);h=Math.min(h,caps[1]);
    }
    if(w!==p.w||h!==p.h) Object.assign(p,bounded(p.x+(p.w-w)/2,p.y+(p.h-h)/2,w,h));
  }
}

/** A percentage height is in H while a percentage width is in W=1.6H.
 * Compute the rotated AABB in both coordinates; scale the frame uniformly
 * only if it physically cannot fit, otherwise translate its center minimally.
 * 1% safety inset protects edges from rounding while preserving approved
 * garment positions. Nothing is cropped to fit.
 */
function fitRotatedFrame(p: CollagePlacement): void {
  const rad=Math.abs(p.rot)*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
  const box=(w:number,h:number)=>({w:c*w+s*h/COLLAGE_ASPECT_RATIO,h:c*h+s*w*COLLAGE_ASPECT_RATIO});
  let w=p.w,h=p.h;
  const original=box(w,h),limit=97.98;
  const k=Math.min(1,limit/original.w,limit/original.h);
  if(k<1){w=round2(w*k);h=round2(h*k);}
  const aabb=box(w,h),inset=1.01;
  const cx=Math.max(inset+aabb.w/2,Math.min(100-inset-aabb.w/2,p.x+p.w/2));
  const cy=Math.max(inset+aabb.h/2,Math.min(100-inset-aabb.h/2,p.y+p.h/2));
  p.x=round2(cx-w/2);p.y=round2(cy-h/2);p.w=w;p.h=h;
}

/** Small items occupy zones of the actual visible upper-garment slot, not
 * arbitrary empty template cells. If several items share a zone, pick the
 * neighboring option with the least accessory-to-accessory overlap.
 * Without clothing (e.g. a jewelry-only collection) keep the normal template.
 */
function placeSemanticAccessories(items: LayoutItem[], placements: CollagePlacement[]): void {
  const upper = placements.filter(p => ['outer', 'top', 'one_piece'].includes(p.role))
    .sort((a, b) => anchorPriority(b.role, items[b.itemIndex].subcategory) -
      anchorPriority(a.role, items[a.itemIndex].subcategory) || b.w * b.h - a.w * a.h)[0];
  const bottom = placements.find(p => p.role === 'bottom');
  const anchor = upper ?? bottom;
  if (!anchor) return;
  const taken: Rect[] = [];
  const ax = anchor.x, ay = anchor.y, aw = anchor.w, ah = anchor.h;
  const anchorCenter = ax + aw / 2;
  // Preserve the accepted footprint of ordinary 4/5-piece fits. When a
  // necklace or watch displaces a bag's generic slot, put it back at a side.
  const order: AccessoryAnchor[] = ['shoes', 'bag', 'ear', 'head', 'neck', 'wrist', 'chest', 'waist'];
  const entries = placements.flatMap(p => {
    const kind = accessoryAnchor(items[p.itemIndex], p.role);
    return kind ? [{p, kind, item: items[p.itemIndex]}] : [];
  }).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  for (const {p, kind, item} of entries) {
    let candidates: Rect[] = [];
    const rect = (x: number, y: number, w: number, h: number) => bounded(x, y, w, h);
    switch (kind) {
      case 'shoes': {
        // Real shoes stay near the feet / lower hems; retain approved slots
        // for normal sets and never turn tiny socks into hero-size objects.
        const socks = item.subcategory === 'socks', longBoot = ['long_boots','hiking_boots','rain_boots'].includes(item.subcategory??'');
        if (!socks && !longBoot && p.y >= 60 && p.w <= 43) candidates.push(p);
        const w = socks ? 13 : longBoot ? 23 : 36, h = socks ? 17 : longBoot ? 41 : 26;
        const y = longBoot ? 56 : 70;
        const bx = bottom ? bottom.x + bottom.w * .55 - w / 2 : ax + aw * .8;
        candidates.push(rect(bx, y, w, h), rect(58, y+2, w, h), rect(23, y+6, w, h));
        break;
      }
      case 'bag': {
        const small=item.subcategory==='clutch', large=['backpack','luggage','duffel_bag','hiking_backpack','suitcase'].includes(item.subcategory??'');
        const w=small?19:large?28:24,h=small?22:large?40:30;
        if (!small&&!large&&p.w <= 27 && p.y >= 48 && (p.x <= 16 || p.x >= 66)) candidates.push(p);
        candidates.push(rect(ax - 2, ay + ah * .66, w, h), rect(75, 42, w, h), rect(1, 45, w, h));
        break;
      }
      case 'ear':
        // Left of the shoulder / collar, as requested, rather than a ring in
        // the shoe or handbag slot. A pair of earrings stays a single asset.
        candidates.push(rect(ax - 3, ay + ah * .09, 11, 16),
          rect(ax - 3, ay + ah * .25, 11, 16),
          rect(ax + aw * .16 - 6, ay - 2, 11, 16));
        break;
      case 'head':
        candidates.push(rect(anchorCenter + 9, ay - 4, 22, 20), rect(anchorCenter - 7, ay - 5, 22, 20),
          rect(anchorCenter - 24, ay - 5, 22, 20));
        break;
      case 'neck': {
        const scarf = /scarf|shawl|tie/i.test(item.subcategory ?? '') || /围巾|丝巾|领带|披肩/.test(item.name ?? '');
        const w = scarf ? 23 : 15, h = scarf ? 24 : 20;
        candidates.push(rect(anchorCenter + 3 - w / 2, ay + ah * .06, w, h),
          rect(anchorCenter + 12 - w / 2, ay + ah * .04, w, h),
          rect(anchorCenter - 13 - w / 2, ay + ah * .12, w, h));
        break;
      }
      case 'wrist': {
        // Beneath the sleeve cuff; a sleeveless/short top has a higher arm line.
        const longSleeve = anchor.role === 'outer' || ['sweater_knit','hoodie_sweatshirt','shirt','blouse'].includes(items[anchor.itemIndex].subcategory ?? '');
        const cuffY = ay + ah * (longSleeve ? .71 : .52);
        const w = item.subcategory === 'gloves' ? 19 : 12, h = item.subcategory === 'gloves' ? 23 : 17;
        candidates.push(rect(ax + aw * .86 - w/2, cuffY, w, h),
          rect(ax + aw * .13 - w/2, cuffY, w, h),
          rect(ax + aw * .91 - w/2, cuffY + 11, w, h));
        break;
      }
      case 'chest':
        candidates.push(rect(anchorCenter - 14, ay + ah*.25, 11, 15), rect(anchorCenter + 5, ay + ah*.22, 11, 15));
        break;
      case 'waist':
        candidates.push(rect(anchorCenter - 11, ay + ah*.48, 22, 12), rect(anchorCenter + 4, ay + ah*.50, 22, 12));
        break;
    }
    if (!candidates.length) continue;
    const penalty = (rect: Rect) => taken.reduce((sum, prior) => sum + overlap(rect, prior), 0) / (rect.w * rect.h);
    const best = candidates.reduce((best, candidate) => penalty(candidate) < penalty(best) - .02 ? candidate : best);
    Object.assign(p, best, { emphasis: 'accent' as const });
    // Small ornaments shouldn't all be tilted like clothing cutouts.
    if (!['shoes', 'bag', 'head'].includes(kind)) p.rot = 0;
    taken.push(best);
  }
}

export function pickPrimaryImage(images?: ImageRef[] | null): ImageRef | null {
  if (!images || images.length === 0) return null;
  return images.find((image) => image.isPrimary) ?? images[0] ?? null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function makeSlot(
  x: number,
  y: number,
  w: number,
  h: number,
  rot: number,
  z: number,
  prefer: CollageRole[],
  emphasis: CollageEmphasis,
): CollageSlotTemplate {
  return { x, y, w, h, rot, z, prefer, emphasis };
}

const OUTER_FIRST: CollageRole[] = ['outer', 'one_piece', 'top', 'bottom', 'other'];
const TOP_FIRST: CollageRole[] = ['top', 'outer', 'one_piece', 'other'];
const BOTTOM_FIRST: CollageRole[] = ['bottom', 'one_piece', 'outer', 'top', 'other'];
const SHOE_FIRST: CollageRole[] = ['shoes', 'bag', 'hat', 'accessory', 'other'];
const BAG_FIRST: CollageRole[] = ['bag', 'hat', 'accessory', 'shoes', 'other'];
const HAT_FIRST: CollageRole[] = ['hat', 'bag', 'accessory', 'shoes', 'other'];
const ACCESSORY_FIRST: CollageRole[] = ['accessory', 'bag', 'hat', 'shoes', 'other'];
const ANY: CollageRole[] = [
  'outer',
  'one_piece',
  'top',
  'bottom',
  'shoes',
  'bag',
  'hat',
  'accessory',
  'other',
];

function templatesForCount(count: number, roles: CollageRole[]): CollageSlotTemplate[] {
  if (count <= 7) {
    if (count === 3) {
      return roles.includes('shoes') ? TEMPLATE_3_ACCENT : TEMPLATE_3_INNER;
    }
    return TEMPLATES[count];
  }
  return TEMPLATE_8_BASE.concat(buildExtraSlots(count - 8));
}

// 保留既有的左外套、右裤、错落内搭和鞋包的位置。轻微错开并缩小小件，
// 减少相邻主件大面积互相遮挡，让裤脚与鞋的轮廓更完整。
const SLOT_COAT = makeSlot(4, 3, 46, 91, -4, 1, OUTER_FIRST, 'hero');
const SLOT_PANTS = makeSlot(57, 6, 37, 70, 4, 2, BOTTOM_FIRST, 'secondary');
const SLOT_INNER_TOP = makeSlot(34, 26, 38, 60, -1.5, 3, TOP_FIRST, 'secondary');
const SLOT_SHOES = makeSlot(59, 70, 37, 26, 2, 4, SHOE_FIRST, 'accent');
const SLOT_ACCENT_LEFT = makeSlot(2, 63, 24, 30, -3, 5, ACCESSORY_FIRST, 'accent');

const TEMPLATE_3_ACCENT: CollageSlotTemplate[] = [
  makeSlot(7, 3, 47, 91, -4, 1, OUTER_FIRST, 'hero'),
  makeSlot(49, 9, 42, 75, 4, 2, BOTTOM_FIRST, 'secondary'),
  makeSlot(51, 70, 41, 26, -2, 3, SHOE_FIRST, 'accent'),
];

const TEMPLATE_3_INNER: CollageSlotTemplate[] = [
  makeSlot(4, 3, 46, 90, -4, 1, OUTER_FIRST, 'hero'),
  makeSlot(57, 6, 37, 74, 4, 2, BOTTOM_FIRST, 'secondary'),
  makeSlot(36, 33, 38, 56, -2, 3, TOP_FIRST, 'accent'),
];

const TEMPLATES: Record<number, CollageSlotTemplate[]> = {
  1: [makeSlot(16, 3, 68, 94, -1.5, 1, ANY, 'hero')],
  2: [
    makeSlot(6, 4, 49, 90, -4, 1, OUTER_FIRST, 'hero'),
    makeSlot(41, 30, 48, 60, 3, 2, BOTTOM_FIRST, 'secondary'),
  ],
  3: TEMPLATE_3_ACCENT,
  4: [SLOT_COAT, SLOT_PANTS, SLOT_INNER_TOP, SLOT_SHOES],
  5: [SLOT_COAT, SLOT_PANTS, SLOT_INNER_TOP, SLOT_SHOES, SLOT_ACCENT_LEFT],
  6: [
    SLOT_COAT,
    SLOT_PANTS,
    SLOT_INNER_TOP,
    SLOT_SHOES,
    SLOT_ACCENT_LEFT,
    makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
  ],
  7: [
    SLOT_COAT,
    SLOT_PANTS,
    SLOT_INNER_TOP,
    SLOT_SHOES,
    SLOT_ACCENT_LEFT,
    makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
    makeSlot(23, 72, 24, 26, 3, 7, ACCESSORY_FIRST, 'accent'),
  ],
};

const TEMPLATE_8_BASE: CollageSlotTemplate[] = [
  SLOT_COAT,
  SLOT_PANTS,
  SLOT_INNER_TOP,
  SLOT_SHOES,
  SLOT_ACCENT_LEFT,
  makeSlot(72, 0, 25, 28, 4, 6, HAT_FIRST, 'accent'),
  makeSlot(23, 72, 24, 26, 3, 7, ACCESSORY_FIRST, 'accent'),
  makeSlot(75, 34, 23, 28, -3, 8, BAG_FIRST, 'accent'),
];

const EXTRA_ACCENT_SLOTS: Array<{ x: number; y: number; w: number; h: number; rot: number }> = [
  { x: 44, y: 0, w: 22, h: 24, rot: -3 },
  { x: 0, y: 34, w: 23, h: 24, rot: 3 },
  { x: 74, y: 58, w: 23, h: 22, rot: -2 },
  { x: 44, y: 72, w: 23, h: 22, rot: 3 },
  { x: 34, y: 4, w: 21, h: 22, rot: 2 },
  { x: 12, y: 42, w: 21, h: 22, rot: -3 },
  { x: 60, y: 42, w: 21, h: 22, rot: 2 },
  { x: 80, y: 20, w: 19, h: 20, rot: -4 },
];

function buildExtraSlots(extraCount: number): CollageSlotTemplate[] {
  const extras: CollageSlotTemplate[] = [];
  const perSlot = [HAT_FIRST, SHOE_FIRST, BAG_FIRST, ACCESSORY_FIRST, ANY];
  for (let index = 0; index < extraCount; index += 1) {
    const base = EXTRA_ACCENT_SLOTS[index % EXTRA_ACCENT_SLOTS.length];
    const cycle = Math.floor(index / EXTRA_ACCENT_SLOTS.length);
    const shift = cycle * 2;
    extras.push(
      makeSlot(
        Math.min(96 - base.w, base.x + (cycle % 2 === 0 ? 0 : 1.5)),
        Math.min(96 - base.h, base.y + shift),
        base.w,
        base.h,
        base.rot + (cycle % 2 === 0 ? 0 : 1.5),
        9 + index,
        perSlot[index % perSlot.length],
        'accent',
      ),
    );
  }
  return extras;
}
