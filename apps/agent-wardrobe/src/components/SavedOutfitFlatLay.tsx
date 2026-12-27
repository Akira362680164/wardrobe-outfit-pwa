import { useEffect, useMemo, useRef, useState } from 'react';
import { ImageOff } from './Icons';
import type { Garment, OutfitLayoutMember } from '../contract';
import { buildSavedOutfitStrips } from '../utils/savedOutfitFlatLay';
import { buildOwnedCollageMembers } from '../utils/collageMembers';
import { JOINT_COLLAGE, OutfitCollage } from './OutfitCollage';

/** Same transparent, layered composition as Today's recommendation.
 * The enclosing saved card is the single click target; original photos
 * and individual member controls remain available in its detail sheet. */
export function SavedOutfitFlatLay({
  itemIds,
  layoutMembers,
  garmentMap,
  resolving = false,
  firstBoardOnly = false,
  onRefreshSignature,
}: {
  itemIds: string[];
  layoutMembers?: readonly OutfitLayoutMember[];
  garmentMap: ReadonlyMap<string, Garment>;
  resolving?: boolean;
  firstBoardOnly?: boolean;
  onRefreshSignature?: () => unknown;
}) {
  const listPreview = JOINT_COLLAGE && firstBoardOnly;
  const host = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(!listPreview || typeof IntersectionObserver === 'undefined');
  const hasMembers = itemIds.length > 0;
  useEffect(() => {
    if (!listPreview || !host.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setNearby(entry.isIntersecting),
      { rootMargin: '420px 0px' });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [listPreview, hasMembers]);
  const legacyStrips = useMemo(
    () => JOINT_COLLAGE ? [] : buildSavedOutfitStrips(itemIds.map(id => ({id, garment: garmentMap.get(id)}))),
    [itemIds, garmentMap],
  );
  const jointMembers = useMemo(
    () => buildOwnedCollageMembers(itemIds, garmentMap, layoutMembers),
    [itemIds, garmentMap, layoutMembers],
  );
  if (!itemIds.length || (JOINT_COLLAGE && !jointMembers.items.length)) {
    return (
      <div className="saved-flatlay-empty" aria-label="没有关联单品">
        <ImageOff size={22} aria-hidden="true" />
        <span>没有关联单品</span>
      </div>
    );
  }
  if (JOINT_COLLAGE) {
    return (
      <div
        className={`saved-flatlay saved-flatlay--joint${firstBoardOnly ? ' saved-flatlay--first-board' : ' saved-flatlay--full'}`}
        ref={host}
        aria-busy={resolving || (listPreview && !nearby)}
        aria-label={`套装的 ${jointMembers.items.length} 件关联单品`}
      >
        {listPreview && !nearby ? (
          <div className="saved-flatlay-placeholder" aria-hidden="true">
            <div className="outfit-collage outfit-collage--main" data-state="pending" />
          </div>
        ) : <OutfitCollage
          items={jointMembers.items}
          layoutMembers={jointMembers.layoutMembers}
          variant="main"
          interactive={false}
          firstBoardOnly={firstBoardOnly}
          onRefreshSignature={onRefreshSignature}
        />}
      </div>
    );
  }
  return (
    <div className="saved-flatlay" aria-busy={resolving} aria-label={`套装的 ${itemIds.length} 件关联单品`}>
      {legacyStrips.map((items, index) => (
        <OutfitCollage key={index} items={items} layoutMembers={layoutMembers} variant="main" interactive={false} onRefreshSignature={onRefreshSignature} />
      ))}
    </div>
  );
}
