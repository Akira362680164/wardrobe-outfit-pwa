import { useMemo } from 'react';
import { ImageOff } from './Icons';
import type { Garment, OutfitLayoutMember } from '../contract';
import { buildSavedOutfitStrips } from '../utils/savedOutfitFlatLay';
import { OutfitCollage } from './OutfitCollage';

/** Same transparent, layered composition as Today's recommendation.
 * The enclosing saved card is the single click target; original photos
 * and individual member controls remain available in its detail sheet. */
export function SavedOutfitFlatLay({
  itemIds,
  layoutMembers,
  garmentMap,
  resolving = false,
  onRefreshSignature,
}: {
  itemIds: string[];
  layoutMembers?: readonly OutfitLayoutMember[];
  garmentMap: ReadonlyMap<string, Garment>;
  resolving?: boolean;
  onRefreshSignature?: () => unknown;
}) {
  const strips = useMemo(
    () => buildSavedOutfitStrips(itemIds.map(id => ({id, garment: garmentMap.get(id)}))),
    [itemIds, garmentMap],
  );
  if (!itemIds.length) {
    return (
      <div className="saved-flatlay-empty" aria-label="没有关联单品">
        <ImageOff size={22} aria-hidden="true" />
        <span>没有关联单品</span>
      </div>
    );
  }
  return (
    <div className="saved-flatlay" aria-busy={resolving} aria-label={`套装的 ${itemIds.length} 件关联单品`}>
      {strips.map((items, index) => (
        <OutfitCollage key={index} items={items} layoutMembers={layoutMembers} variant="main" interactive={false} onRefreshSignature={onRefreshSignature} />
      ))}
    </div>
  );
}
