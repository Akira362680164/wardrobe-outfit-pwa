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
