import { describe, expect, it } from 'vitest';
import { diffDraftFields, diffOutfitFields } from './revisionConflict';
import type { AttributeDraft } from '../contract';

const base: AttributeDraft = {
  name: '藏青针织衫',
  category: 'tops',
  subcategory: 'knit',
  colors: { mode: 'single', primary: '藏青' },
  productColorName: '',
  productColorCode: '',
  seasons: ['spring', 'autumn'],
  styles: ['commute'],
  minC: '12',
  maxC: '22',
  material: '羊毛',
  price: '399',
  notes: '初始备注',
  status: 'active',
};

describe('revisionConflict helpers', () => {
  it('returns empty list when server snapshot matches edit base regardless of array order', () => {
    expect(diffDraftFields(base, { ...base, seasons: ['autumn', 'spring'] })).toEqual([]);
  });

  it('lists exact changed fields when server revision moved during edit', () => {
    expect(
      diffDraftFields(base, {
        ...base,
        name: '藏青圆领毛衣',
        notes: 'AI 补全备注',
        maxC: '20',
      }),
    ).toEqual(['名称', '最高温', '备注']);
  });

  it('detects outfit name and scene drift separately', () => {
    expect(diffOutfitFields({ name: 'A', scene: '通勤' }, { name: 'A', scene: '通勤' })).toEqual([]);
    expect(diffOutfitFields({ name: 'A', scene: '通勤' }, { name: 'B', scene: '约会' })).toEqual([
      '搭配名称',
      '适用场景',
    ]);
  });
});
