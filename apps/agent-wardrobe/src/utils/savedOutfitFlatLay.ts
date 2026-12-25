import type { Garment } from '../contract';

/** Distinct references to owner-scoped garment records; never a generated cover. */
export type FlatLayMember = { id: string; garment?: Garment };

/** Reuse Today's established layered art direction. Exceptionally large
 * outfits stay in one card and get multiple balanced strips: never truncate. */
export function buildSavedOutfitStrips(members: FlatLayMember[]): FlatLayMember[][] {
  const count = Math.ceil(members.length / 9);
  const strips: FlatLayMember[][] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((members.length - offset) / (count - i));
    strips.push(members.slice(offset, offset + size));
    offset += size;
  }
  return strips;
}
