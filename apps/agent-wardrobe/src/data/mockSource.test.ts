import { describe, expect, it } from 'vitest';
import {
  ActionError,
  buildGarmentPatch,
  buildWishlistPatch,
  garmentToDraft,
  validateAttributeDraft,
  wishlistToDraft,
} from '../contract';
import { createMockSource } from './mockSource';

describe('mockSource contract behaviors', () => {
  it('returns 409 with current entity on stale expectedRevision', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const first = await source.getGarment({ id: 'g-01' });
    const updated = await source.updateGarment({
      id: 'g-01',
      expectedRevision: first.revision,
      clientMutationId: 'mut-rev-1',
      patch: { notes: '第一次修改' },
    });
    expect(updated.item.revision).toBe(first.revision + 1);

    let caught: unknown;
    try {
      await source.updateGarment({
        id: 'g-01',
        expectedRevision: first.revision,
        clientMutationId: 'mut-rev-2',
        patch: { notes: '过期覆盖' },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ActionError);
    const actionErr = caught as ActionError;
    expect(actionErr.code).toBe('revision_conflict');
    expect((actionErr.current as { notes?: string }).notes).toBe('第一次修改');
  });

  it('replays identical result for same clientMutationId without double mutation', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const item = await source.getGarment({ id: 'g-05' });
    const first = await source.updateGarment({
      id: 'g-05',
      expectedRevision: item.revision,
      clientMutationId: 'mut-idem-1',
      patch: { material: '纯羊绒' },
    });
    const replay = await source.updateGarment({
      id: 'g-05',
      expectedRevision: item.revision,
      clientMutationId: 'mut-idem-1',
      patch: { material: '纯羊绒' },
    });
    expect(replay.syncVersion).toBe(first.syncVersion);
    expect(replay.item.revision).toBe(first.item.revision);
    expect(replay.item.material).toBe('纯羊绒');
  });

  it('removes deleted garment from listGarments and getGarment', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const target = await source.getGarment({ id: 'g-11' });
    await source.deleteGarment({
      id: target.id,
      expectedRevision: target.revision,
      clientMutationId: 'mut-del-1',
    });
    const list = await source.listGarments();
    expect(list.items.some((g) => g.id === target.id)).toBe(false);
    await expect(source.getGarment({ id: target.id })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('creates a garment in wardrobe when wishlist status becomes purchased', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const wish = await source.getWishlistItem({ id: 'w-01' });
    const res = await source.setWishlistStatus({
      id: wish.id,
      status: 'purchased',
      expectedRevision: wish.revision,
      clientMutationId: 'mut-wish-buy',
    });
    expect(res.item.status).toBe('purchased');
    expect(res.createdGarment).toBeDefined();
    expect(res.item.convertedGarmentId).toBe(res.createdGarment?.id);

    const wardrobe = await source.listGarments();
    expect(wardrobe.items.some((g) => g.id === res.createdGarment?.id)).toBe(true);
  });

  it('supports empty, disconnected and fail action scenarios', async () => {
    const empty = createMockSource({ scenario: 'empty', minDelayMs: 0, maxDelayMs: 0 });
    expect((await empty.listGarments()).total).toBe(0);

    const disconnected = createMockSource({ scenario: 'disconnected', minDelayMs: 0, maxDelayMs: 0 });
    await expect(disconnected.listGarments()).rejects.toMatchObject({ code: 'not_connected' });

    const failing = createMockSource({ failAction: 'updateGarment', minDelayMs: 0, maxDelayMs: 0 });
    await expect(
      failing.updateGarment({
        id: 'g-01',
        expectedRevision: 1,
        clientMutationId: 'mut-fail',
        patch: { name: '测试失败' },
      }),
    ).rejects.toMatchObject({ code: 'server' });
  });
});

describe('attribute editor diff builders', () => {
  it('buildGarmentPatch returns only changed fields', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const garment = await source.getGarment({ id: 'g-01' });
    const initial = garmentToDraft(garment);
    const unchanged = buildGarmentPatch(initial, { ...initial });
    expect(unchanged).toEqual({});

    const next = {
      ...initial,
      name: '驼色长款羊毛大衣',
      status: 'laundry' as const,
      maxC: '15',
      notes: '  干洗后穿  ',
      colors: { mode: 'main_with_accent' as const, primary: '驼', accents: ['黑'] },
    };
    const patch = buildGarmentPatch(initial, next);
    expect(patch).toEqual({
      name: '驼色长款羊毛大衣',
      status: 'laundry',
      temperatureRange: { minC: -2, maxC: 15 },
      notes: '干洗后穿',
      colors: { mode: 'main_with_accent', primary: '驼', accents: ['黑'] },
    });
  });

  it('omits retired storage location even when a legacy draft leaks the old property; preserves data via revision-safe partial patch', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const garment = await source.getGarment({ id: 'g-01' });
    const initial = garmentToDraft(garment);
    expect(initial).not.toHaveProperty('locationId');
    const staleInitial = { ...initial, locationId: garment.locationId };
    const staleEdited = { ...initial, name: '测试名称', locationId: 'loc-guest' };
    const patch = buildGarmentPatch(staleInitial, staleEdited);
    expect(patch).toEqual({ name: '测试名称' });
    await source.updateGarment({id:garment.id,expectedRevision:garment.revision,clientMutationId:'test-no-location-change',patch});
    const after = await source.getGarment({id:garment.id});
    expect(after.locationId).toBe(garment.locationId);
    expect(after.revision).toBe(garment.revision + 1);
  });
  it('can save applicable inferred fields and leave non-applicable temperature blank', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const garment = await source.getGarment({id:'g-01'});
    const initial = garmentToDraft({...garment,seasons:[],styles:[],temperatureRange:undefined});
    const next={...initial,seasons:['autumn','winter'],styles:['casual'],minC:'5',maxC:'15',notes:'AI估算：内搭针织，日常通勤'};
    expect(validateAttributeDraft(next)).toBeNull();
    expect(buildGarmentPatch(initial,next)).toEqual({seasons:['autumn','winter'],styles:['casual'],temperatureRange:{minC:5,maxC:15},notes:'AI估算：内搭针织，日常通勤'});
    const noTemp={...initial,category:'bags',subcategory:'backpack'};
    expect(validateAttributeDraft(noTemp)).toBeNull();
    expect(buildGarmentPatch(initial,noTemp)).not.toHaveProperty('temperatureRange');
  });

  it('buildWishlistPatch omits locationId/status and validates draft constraints', async () => {
    const source = createMockSource({ minDelayMs: 0, maxDelayMs: 0 });
    const wish = await source.getWishlistItem({ id: 'w-01' });
    const initial = wishlistToDraft(wish);
    const draft = { ...initial, price: '599', material: '', minC: '20', maxC: '10' };
    expect(validateAttributeDraft(draft)).toBe('最低温度不能高于最高温度');

    const valid = { ...initial, price: '599', material: '' };
    expect(validateAttributeDraft(valid)).toBeNull();
    expect(buildWishlistPatch(initial, valid)).toEqual({ price: 599, material: null });
  });
});

describe('expanded catalog', () => {
  it('persists verified official shade fields and filters by specific subcategory and hue', async () => {
    const source=createMockSource({minDelayMs:0,maxDelayMs:0});
    const g=await source.getGarment({id:'g-01'});
    await source.updateGarment({id:g.id,expectedRevision:g.revision,clientMutationId:'catalog-fixture',patch:{category:'tops',subcategory:'hardshell',colors:{mode:'main_with_accent',primary:'墨绿',accents:['雾蓝']},productColorName:'Synthetic shade',productColorCode:'QA-01'}});
    const result=await source.listGarments({filter:{category:'tops',subcategory:'hardshell',colorFamily:'blue'}});
    expect(result.items[0]).toMatchObject({id:g.id,productColorName:'Synthetic shade',productColorCode:'QA-01'});
  });
});

describe('garment review authority',()=>{
 it('ordinary edits preserve flags; partial and complete explicit review persist separately',async()=>{
  const source=createMockSource({minDelayMs:0,maxDelayMs:0});
  const item=await source.getGarment({id:'g-02'});
  expect(item.needsReview).toBe(true);expect(item.reviewIssues).toHaveLength(2);
  const firstPage=await source.listGarments({filter:{needsReview:true},limit:1});expect(firstPage.items).toHaveLength(1);expect(firstPage.total).toBe(3);expect(firstPage.nextCursor).toBeTruthy();
  const nextPage=await source.listGarments({filter:{needsReview:true},limit:1,cursor:firstPage.nextCursor});expect(nextPage.items[0].id).not.toBe(firstPage.items[0].id);
  const normal=await source.updateGarment({id:item.id,expectedRevision:item.revision,clientMutationId:'ordinary-review-fixture',patch:{notes:'ordinary'}});
  expect(normal.item.needsReview).toBe(true);expect(normal.item.reviewIssues).toEqual(item.reviewIssues);
  const issues=normal.item.reviewIssues!.map((i,n)=>({...i,status:n===0?'confirmed' as const:'pending' as const}));
  const partial=await source.updateGarment({id:item.id,expectedRevision:normal.item.revision,clientMutationId:'partial-review-fixture',patch:{reviewIssues:issues,needsReview:true}});
  expect(partial.item.needsReview).toBe(true);
  const complete=await source.updateGarment({id:item.id,expectedRevision:partial.item.revision,clientMutationId:'complete-review-fixture',patch:{reviewIssues:issues.map((i,n)=>({...i,status:n===0?'confirmed':'skipped'})),needsReview:false,material:null}});
  expect(complete.item.needsReview).toBe(false);expect(complete.item.material).toBeUndefined();
 });
});
