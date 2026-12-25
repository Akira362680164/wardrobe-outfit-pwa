import type { Garment } from '../contract';
import { bodyZoneForItem } from './collageLayout';

/** Distinct references to owner-scoped garment records; never a generated cover. */
export type FlatLayMember = { id: string; garment?: Garment };

const CORE_ZONES = new Set(['head', 'upper', 'one_piece', 'lower']);
const MAX_STRIP_SIZE = 9;

function balancedChunks<T>(items: T[]): T[][] {
  if (!items.length) return [];
  const count = Math.ceil(items.length / MAX_STRIP_SIZE);
  const strips: T[][] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((items.length - offset) / (count - i));
    strips.push(items.slice(offset, offset + size));
    offset += size;
  }
  return strips;
}

/** Reuse Today's established layered art direction. Exceptionally large
 * outfits stay in one card and group the semantic core (head/upper/one_piece/
 * lower + primary shoe + primary bag) on the first strip before overflowing
 * extra accessories/replacements to balanced trailing strips: never truncate. */
export function buildSavedOutfitStrips(members: FlatLayMember[]): FlatLayMember[][] {
  if (members.length <= MAX_STRIP_SIZE) {
    return members.length ? [members] : [];
  }

  const core: FlatLayMember[] = [];
  const overflow: FlatLayMember[] = [];
  let hasPrimaryShoe = false;
  let hasPrimaryBag = false;

  for (const member of members) {
    const g = member.garment;
    if (!g) {
      overflow.push(member);
      continue;
    }
    const zone = bodyZoneForItem({ category: g.category, subcategory: g.subcategory, name: g.name });
    if (CORE_ZONES.has(zone)) {
      core.push(member);
    } else if (zone === 'feet' && g.category === 'shoes' && !hasPrimaryShoe) {
      core.push(member);
      hasPrimaryShoe = true;
    } else if (zone === 'bag' && !hasPrimaryBag) {
      core.push(member);
      hasPrimaryBag = true;
    } else {
      overflow.push(member);
    }
  }

  if (core.length === 0) {
    return balancedChunks(members);
  }
  if (core.length > MAX_STRIP_SIZE) {
    return [...balancedChunks(core), ...balancedChunks(overflow)];
  }
  return [core, ...balancedChunks(overflow)];
}
