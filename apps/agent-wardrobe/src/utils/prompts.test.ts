import { describe, expect, it } from 'vitest';
import { buildOutfitImagePrompt, buildPlanOutfitImagePrompt, buildWishlistOutfitImagePrompt } from './prompts';

const members = new Map([['g-real-a', { name: '实有外套' }], ['g-real-b', { name: '实有长裤' }]]);
const memberIds = ['g-real-a', 'g-real-b'];

describe('实际穿搭生图复制指令', () => {
  it('uses exact saved outfit, actual member IDs and actual names, and never requests a write', () => {
    const prompt = buildOutfitImagePrompt({ id: 'outfit-actual', name: '实有套装', itemIds: memberIds }, members)!;
    expect(prompt).toContain('"outfitId":"outfit-actual"');
    expect(prompt).toContain('"id":"g-real-a","name":"实有外套"');
    expect(prompt).toContain('"id":"g-real-b","name":"实有长裤"');
    expect(prompt).toContain('getOutfit({id:outfitId})');
    expect(prompt).toContain('getGarment({id})');
    expect(prompt).toContain('getWardrobeImage({resource:"garments",entityId:id,assetId,variant:"original"})');
    expect(prompt).toContain('isPrimary');
    expect(prompt).toContain('完整 SHA-256');
    expect(prompt).toContain('虚构成年模特');
    expect(prompt).toContain('不自行替换');
    expect(prompt).toContain('等我后续明确同意');
  });

  it('identifies the actual chosen backup rather than a current primary or uncommitted draft', () => {
    const prompt = buildPlanOutfitImagePrompt({ id: 'backup-actual', date: '2026-12-25', role: 'backup', title: '备选', itemIds: memberIds }, members)!;
    expect(prompt).toContain('"planId":"backup-actual"');
    expect(prompt).toContain('"role":"backup"');
    expect(prompt).toContain('getToday({date})');
    expect(prompt).toContain('不把其他主推、备选或未保存草稿混入');
    expect(prompt).not.toContain('"outfitId"');
    const withOutfit = buildPlanOutfitImagePrompt({ id: 'plan-actual', date: '2026-12-25', role: 'primary', title: '主计划', outfitId: 'outfit-actual', itemIds: ['unindexed-id'] }, members)!;
    expect(withOutfit).toContain('"outfitId":"outfit-actual"');
    expect(withOutfit).toContain('"id":"unindexed-id"');
    expect(withOutfit).not.toContain('实有外套');
  });

  it('keeps wishlist preview separate from owned garments and instructs genuine candidate image read', () => {
    const prompt = buildWishlistOutfitImagePrompt({ id: 'wish-actual', name: '待购款' }, { title: '试搭', itemIds: memberIds, reason: '' }, members)!;
    expect(prompt).toContain('"wishlistId":"wish-actual"');
    expect(prompt).toContain('"candidateName":"待购款"');
    expect(prompt).toContain('"ownedMembers":[');
    expect(prompt).toContain('getWishlistItem({id:wishlistId})');
    expect(prompt).toContain('getWardrobeImage({resource:"wishlist",entityId:wishlistId,assetId,variant:"original"})');
    expect(prompt).toContain('尚未拥有');
    expect(prompt).toContain('未购商品不得冒充已拥有单品');
  });

  it('does not expose a copy action when source or any real member ID is absent', () => {
    expect(buildOutfitImagePrompt({ id: '', name: 'x', itemIds: memberIds }, members)).toBeNull();
    expect(buildOutfitImagePrompt({ id: 'actual', name: 'x', itemIds: [' '] }, members)).toBeNull();
    expect(buildPlanOutfitImagePrompt({ id: 'actual', date: '2026-12-25', title: 'x', role: 'primary', itemIds: [] }, members)).toBeNull();
    expect(buildWishlistOutfitImagePrompt({ id: '', name: 'x' }, { title: 'x', itemIds: memberIds, reason: '' }, members)).toBeNull();
  });

  it('includes explicit layerRole and layerOrder in member refs when layoutMembers exist', () => {
    const lm = [
      { garmentId: 'g-real-a', layerRole: 'shell' as const, layerOrder: 0 },
      { garmentId: 'g-real-b', layerRole: 'mid' as const, layerOrder: 1 },
    ];
    const prompt = buildPlanOutfitImagePrompt(
      { id: 'plan-layered', date: '2026-12-26', role: 'primary', title: '三层户外', itemIds: memberIds, layoutMembers: lm },
      members,
    )!;
    expect(prompt).toContain('"layerRole":"shell","layerOrder":0');
    expect(prompt).toContain('"layerRole":"mid","layerOrder":1');
  });
});
