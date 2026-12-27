import type { CollageRole, LayoutBodyZone, LayoutItem } from './collageLayout';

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
  'cape',
  'hardshell',
  'softshell',
  'wind_shell',
  'down_vest',
  'insulated_jacket',
  'raincoat',
  'blazer',
  'bomber_jacket',
  'fleece_jacket',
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

export type AccessoryAnchor = 'ear' | 'neck' | 'wrist' | 'head' | 'waist' | 'chest' | 'shoes' | 'bag';

const SUBCATEGORY_ANCHOR: Record<string, AccessoryAnchor> = {
  // neck
  necklace: 'neck',
  pendant: 'neck',
  tie: 'neck',
  bow_tie: 'neck',
  scarf: 'neck',
  scarf_shawl: 'neck',
  silk_scarf: 'neck',
  neck_gaiter: 'neck',
  // ear
  earrings: 'ear',
  // head
  hair_accessory: 'head',
  hair_tie: 'head',
  glasses: 'head',
  sunglasses: 'head',
  // wrist / hands
  bracelet_bangle: 'wrist',
  ring: 'wrist',
  watch: 'wrist',
  gloves: 'wrist',
  thermal_gloves: 'wrist',
  cufflinks: 'wrist',
  // waist
  belt_chain: 'waist',
  // chest
  brooch: 'chest',
  // feet
  socks: 'shoes',
  anklet: 'shoes',
  legwarmers: 'shoes',
};

export function bodyZoneForItem(item: LayoutItem): LayoutBodyZone {
  if (item.bodyZone) return item.bodyZone;
  const role = roleForCategory(item.category, item.subcategory);
  if (role === 'outer' || role === 'top') return 'upper';
  if (role === 'one_piece') return 'one_piece';
  if (role === 'bottom') return 'lower';
  if (role === 'shoes') return 'feet';
  if (role === 'bag') return 'bag';
  if (role === 'hat') return 'head';
  if (role === 'accessory') {
    const anchor = accessoryAnchor(item, role);
    if (anchor === 'shoes') return 'feet';
    return anchor ?? 'other';
  }
  return 'other';
}

export function accessoryAnchor(item: LayoutItem, role: CollageRole): AccessoryAnchor | null {
  if (item.bodyZone) {
    switch (item.bodyZone) {
      case 'ear':
      case 'neck':
      case 'wrist':
      case 'head':
      case 'waist':
      case 'chest':
      case 'bag': return item.bodyZone;
      case 'feet': return 'shoes';
      case 'other': return null;
      default: break;
    }
  }
  if (role === 'hat') return 'head';
  if (role === 'shoes' || role === 'bag') return role;
  if (role !== 'accessory') return null;
  if (item.subcategory && SUBCATEGORY_ANCHOR[item.subcategory]) return SUBCATEGORY_ANCHOR[item.subcategory];
  // Backward-compatible fallback for uncategorized records; never reclassify
  // genuine tops or invent a jewelry member from a color or generic note.
  const name = item.name ?? '';
  if (/耳饰|耳环|耳钉|耳坠|earrings?/i.test(name)) return 'ear';
  if (/手链|手镯|手饰|腕表|手表|戒指|手套|袖扣|bracelet|bangle|wristwatch|watch\b|gloves?|\bring\b|cufflink/i.test(name)) return 'wrist';
  if (/项链|颈链|吊坠|围巾|丝巾|领带|领结|披肩|脖套|necklace|pendant|scarf|shawl|necktie|bow\s*tie|neck\s*gaiter/i.test(name)) return 'neck';
  if (/发饰|发夹|发圈|发绳|眼镜|墨镜|太阳镜|hairpin|hair\s*clip|hair\s*tie|glasses|sunglasses/i.test(name)) return 'head';
  if (/腰带|腰链|belt/i.test(name)) return 'waist';
  if (/胸针|brooch/i.test(name)) return 'chest';
  if (/短袜|长袜|脚链|袜套|socks?|anklet|legwarmer/i.test(name)) return 'shoes';
  return null;
}
