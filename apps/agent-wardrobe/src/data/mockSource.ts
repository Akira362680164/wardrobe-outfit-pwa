import { COLOR_HUE_GROUPS } from "../generated/catalog";
import {
  ActionError,
  type DataSource,
  type Garment,
  type PackingList,
  type PlanEntry,
  type SavedOutfit,
  type WishlistItem,
} from '../contract';
import { createInitialMockState, type MockState } from './mockSeed';
import { todayIsoDate } from '../utils/helpers';
import { addAuthorityDays } from '../utils/weatherForecast';

export interface MockSourceOptions {
  scenario?: 'normal' | 'empty' | 'disconnected';
  failAction?: string | null;
  minDelayMs?: number;
  maxDelayMs?: number;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function wait(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createMockSource(options: MockSourceOptions = {}): DataSource {
  const scenario = options.scenario ?? 'normal';
  const failAction = options.failAction ?? null;
  const minDelay = options.minDelayMs ?? 300;
  const maxDelay = options.maxDelayMs ?? 600;
  let state: MockState = createInitialMockState(scenario);
  const idempotencyCache = new Map<string, unknown>();

  const delay = async (action: string) => {
    const ms = minDelay >= maxDelay ? minDelay : Math.round(minDelay + Math.random() * (maxDelay - minDelay));
    await wait(ms);
    if (failAction && failAction === action) {
      throw new ActionError('server', `模拟故障：${action} 暂时不可用，请重试`);
    }
    if (!state.connected && action !== 'getConnectionStatus' && action !== 'saveConnectionToken') {
      throw new ActionError('not_connected', '尚未连接衣橱服务器');
    }
  };

  const bump = () => {
    state.syncVersion += 1;
    state.updatedAt = new Date().toISOString();
    return state.syncVersion;
  };

  const computeStats = () => ({
    total: state.garments.length,
    laundry: state.garments.filter((g) => g.status === 'laundry').length,
    repair: state.garments.filter((g) => g.status === 'repair').length,
    archived: state.garments.filter((g) => g.status === 'archived').length,
  });

  const remember = <T>(key: string | undefined, produce: () => T): T => {
    if (key && idempotencyCache.has(key)) {
      return clone(idempotencyCache.get(key) as T);
    }
    const result = produce();
    if (key) {
      idempotencyCache.set(key, clone(result));
    }
    return clone(result);
  };

  const syncWornDatesForGarments = (itemIds: string[], date: string, add: boolean) => {
    for (const id of itemIds) {
      const target = state.garments.find((g) => g.id === id);
      if (!target) continue;
      if (add) {
        if (!target.wornDates.includes(date)) {
          target.wornDates = [date, ...target.wornDates].sort().reverse();
          target.revision += 1;
          target.updatedAt = new Date().toISOString();
        }
      } else if (target.wornDates.includes(date)) {
        target.wornDates = target.wornDates.filter((d) => d !== date);
        target.revision += 1;
        target.updatedAt = new Date().toISOString();
      }
    }
  };

  return {
    mode: 'mock',

    getSyncVersion: async () => {
      await delay('getSyncVersion');
      return { syncVersion: state.syncVersion, updatedAt: state.updatedAt };
    },

    getConnectionStatus: async () => {
      await delay('getConnectionStatus');
      return {
        mode: 'mock',
        connected: state.connected,
        wardrobeAlias: state.connected ? '本地模拟衣橱' : undefined,
        scopes: state.connected ? ['wardrobe:read', 'wardrobe:write', 'images:read'] : [],
        syncVersion: state.syncVersion,
        lastSyncedAt: state.updatedAt,
      };
    },

    getToday: async (args) => {
      await delay('getToday');
      const actualToday = todayIsoDate();
      const date = args?.date ?? actualToday;
      const isActualToday = date === actualToday;
      const dayPlans = state.plans.filter((p) => p.date === date);
      const worn = dayPlans.find((p) => p.status === 'worn') ?? null;
      const primary =
        dayPlans.find((p) => p.role === 'primary' && p.status !== 'skipped') ?? null;
      const backups = dayPlans.filter((p) => p.role === 'backup' && p.status !== 'skipped');
      const firstTrip = state.packingLists[0] ?? null;
      const weather = isActualToday ? state.weather : null;
      const baseAttribution = state.weather?.attribution ?? null;
      const forecastDays = state.weather
        ? [0, 1, 2].map((offset) => {
            const d = addAuthorityDays(actualToday, offset);
            return {
              date: d,
              city: state.weather!.city,
              locationId: null,
              locationSource: state.weather!.locationSource ?? ('default_city' as const),
              availabilityReason: 'available' as const,
              dayCondition: state.weather!.condition,
              nightCondition: state.weather!.condition,
              dayWeatherCode: state.weather!.weatherCode,
              minC: state.weather!.minC + (offset === 1 ? -1 : offset === 2 ? 1 : 0),
              maxC: state.weather!.maxC + (offset === 1 ? 0 : offset === 2 ? 2 : 0),
              updatedAt: state.weather!.updatedAt,
              fetchedAt: state.updatedAt,
              stale: state.weather!.stale ?? false,
              ...(offset === 0
                ? {
                    currentTempC: state.weather!.tempC,
                    currentFeelsLikeC: state.weather!.feelsLikeC,
                    currentCondition: state.weather!.condition,
                    currentWeatherCode: state.weather!.weatherCode,
                    currentUpdatedAt: state.weather!.updatedAt,
                    currentStale: state.weather!.stale ?? false,
                  }
                : {}),
              attribution: baseAttribution,
            };
          })
        : [];
      const forecast = forecastDays.find((f) => f.date === date) ?? null;
      const weatherDetail = args?.includeWeatherDetail
        ? {
            date,
            city: forecast?.city ?? null,
            locationId: forecast?.locationId ?? null,
            timezone: forecast ? 'Asia/Shanghai' : null,
            availabilityReason: forecast
              ? ('available' as const)
              : state.weather
                ? ('forecast_out_of_range' as const)
                : ('locationless' as const),
            hours: [],
            ...(forecast
              ? {
                  daily: {
                    minC: forecast.minC,
                    maxC: forecast.maxC,
                    dayCondition: forecast.dayCondition,
                    nightCondition: forecast.nightCondition,
                    updatedAt: forecast.updatedAt,
                    fetchedAt: forecast.fetchedAt,
                    stale: forecast.stale,
                    attribution: forecast.attribution ?? undefined,
                  },
                }
              : {}),
            attribution: forecast?.attribution ?? null,
          }
        : undefined;

      return clone({
        date,
        weather,
        ...(forecastDays.length > 0 ? { forecastDays } : {}),
        forecast,
        ...(weatherDetail !== undefined ? { weatherDetail } : {}),
        primary,
        backups,
        worn,
        nextTrip: firstTrip
          ? {
              tripSlug: firstTrip.tripSlug,
              title: firstTrip.title,
              dates: firstTrip.dates,
              locationSummary: firstTrip.locationSummary,
              checked: firstTrip.items.filter((i) => i.checked).length,
              total: firstTrip.items.length,
            }
          : null,
        latestPush: state.latestPush,
        syncVersion: state.syncVersion,
      });
    },

    listGarments: async (args) => {
      await delay('listGarments');
      const filter = args?.filter ?? {};
      const q = filter.query?.trim().toLowerCase() ?? '';
      const filtered = state.garments.filter((g) => {
        if (filter.needsReview!==undefined && !!g.needsReview!==filter.needsReview) return false;
        if (q) {
          const hay = `${g.name} ${g.material ?? ''} ${g.notes ?? ''} ${g.category} ${g.subcategory ?? ''} ${g.productColorName ?? ""} ${g.productColorCode ?? ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (filter.category && g.category !== filter.category) return false;
        if(filter.subcategory && g.subcategory!==filter.subcategory) return false;
        if (filter.season && !g.seasons.includes(filter.season) && !g.seasons.includes('all')) return false;
        if (filter.status && g.status !== filter.status) return false;
        if (filter.locationId && g.locationId !== filter.locationId) return false;
        if (filter.color || filter.colorFamily) {
          const cols =
            g.colors.mode === 'single'
              ? [g.colors.primary]
              : g.colors.mode === 'main_with_accent'
                ? [g.colors.primary, ...g.colors.accents]
                : g.colors.primaries;
          if (filter.color && !cols.includes(filter.color)) return false;
          if(filter.colorFamily && !COLOR_HUE_GROUPS.some(group=>group.id===filter.colorFamily && cols.some(c=>(group.colors as readonly string[]).includes(c)))) return false;
        }
        return true;
      });
      const limit = args?.limit ?? 100;
      const offset = args?.cursor ? Number(args.cursor) : 0;
      const slice = filtered.slice(offset, offset + limit);
      const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null;
      return clone({
        items: slice,
        nextCursor,
        total: filtered.length,
        stats: computeStats(),
        syncVersion: state.syncVersion,
      });
    },

    getGarment: async ({ id }) => {
      await delay('getGarment');
      const found = state.garments.find((g) => g.id === id);
      if (!found) throw new ActionError('not_found', '这件单品已不存在');
      return clone(found);
    },

    listLocations: async () => {
      await delay('listLocations');
      return clone({ items: state.locations, syncVersion: state.syncVersion });
    },

    listOutfits: async (args) => {
      await delay('listOutfits');
      const source = args?.source ?? 'all';
      const items = source === 'all' ? state.outfits : state.outfits.filter((o) => o.source === source);
      return clone({ items, syncVersion: state.syncVersion });
    },

    getOutfit: async ({ id }) => {
      await delay('getOutfit');
      const found = state.outfits.find((o) => o.id === id);
      if (!found) throw new ActionError('not_found', '这套搭配已不存在');
      return clone(found);
    },

    listPlans: async ({ month }) => {
      await delay('listPlans');
      const items = state.plans.filter((p) => p.date.startsWith(month));
      return clone({ month, items, syncVersion: state.syncVersion });
    },

    listPackingLists: async () => {
      await delay('listPackingLists');
      return clone({ items: state.packingLists, syncVersion: state.syncVersion });
    },

    getPackingList: async ({ tripSlug }) => {
      await delay('getPackingList');
      const found = state.packingLists.find((l) => l.tripSlug === tripSlug);
      if (!found) throw new ActionError('not_found', '打包清单不存在');
      return clone(found);
    },

    listWishlist: async (args) => {
      await delay('listWishlist');
      const filter = args?.filter ?? {};
      const items = state.wishlist.filter((w) => {
        if (filter.status && w.status !== filter.status) return false;
        if (filter.verdict && w.assessment?.verdict !== filter.verdict) return false;
        return true;
      });
      return clone({ items, total: items.length, syncVersion: state.syncVersion });
    },

    getWishlistItem: async ({ id }) => {
      await delay('getWishlistItem');
      const found = state.wishlist.find((w) => w.id === id);
      if (!found) throw new ActionError('not_found', '种草记录已不存在');
      return clone(found);
    },

    updateGarment: async ({ id, expectedRevision, clientMutationId, patch }) => {
      await delay('updateGarment');
      return remember(`updateGarment:${clientMutationId}`, () => {
        const idx = state.garments.findIndex((g) => g.id === id);
        if (idx === -1) throw new ActionError('not_found', '这件单品已不存在');
        const current = state.garments[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        const updated: Garment = {
          ...current,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.category !== undefined ? { category: patch.category } : {}),
          ...(patch.subcategory !== undefined ? { subcategory: patch.subcategory ?? undefined } : {}),
          ...(patch.colors !== undefined ? { colors: clone(patch.colors) } : {}),
          ...(patch.seasons !== undefined ? { seasons: [...patch.seasons] } : {}),
          ...(patch.styles !== undefined ? { styles: [...patch.styles] } : {}),
          ...(patch.temperatureRange !== undefined
            ? { temperatureRange: patch.temperatureRange ?? undefined }
            : {}),
          ...(patch.locationId !== undefined ? { locationId: patch.locationId } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.productColorName !== undefined ? {productColorName:patch.productColorName??undefined}:{}),
          ...(patch.productColorCode !== undefined ? {productColorCode:patch.productColorCode??undefined}:{}),
          ...(patch.material !== undefined ? { material: patch.material ?? undefined } : {}),
          ...(patch.price !== undefined ? { price: patch.price ?? undefined } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes ?? undefined } : {}),
          ...(patch.measurements !== undefined ? { measurements: patch.measurements===null?undefined:clone(patch.measurements) } : {}),
          ...(patch.needsReview !== undefined ? { needsReview: patch.needsReview } : {}),
          ...(patch.reviewIssues !== undefined ? { reviewIssues: clone(patch.reviewIssues) } : {}),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        state.garments[idx] = updated;
        return { item: updated, syncVersion: bump() };
      });
    },

    deleteGarment: async ({ id, expectedRevision, clientMutationId }) => {
      await delay('deleteGarment');
      return remember(`deleteGarment:${clientMutationId}`, () => {
        const current = state.garments.find((g) => g.id === id);
        if (!current) throw new ActionError('not_found', '这件单品已不存在');
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        state.garments = state.garments.filter((g) => g.id !== id);
        return { deletedId: id, syncVersion: bump() };
      });
    },

    setPrimaryImage: async ({ garmentId, assetId, expectedRevision, clientMutationId }) => {
      await delay('setPrimaryImage');
      return remember(`setPrimaryImage:${clientMutationId}`, () => {
        const idx = state.garments.findIndex((g) => g.id === garmentId);
        if (idx === -1) throw new ActionError('not_found', '这件单品已不存在');
        const current = state.garments[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        if (!current.images.some((img) => img.assetId === assetId)) {
          throw new ActionError('not_found', '图片不存在');
        }
        const images = current.images
          .map((img) => ({ ...img, isPrimary: img.assetId === assetId }))
          .sort((a, b) => (a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1));
        const updated: Garment = {
          ...current,
          images,
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        state.garments[idx] = updated;
        return { item: updated, syncVersion: bump() };
      });
    },

    deleteGarmentImage: async ({ garmentId, assetId, expectedRevision, clientMutationId }) => {
      await delay('deleteGarmentImage');
      return remember(`deleteGarmentImage:${clientMutationId}`, () => {
        const idx = state.garments.findIndex((g) => g.id === garmentId);
        if (idx === -1) throw new ActionError('not_found', '这件单品已不存在');
        const current = state.garments[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        const remaining = current.images.filter((img) => img.assetId !== assetId);
        if (remaining.length === current.images.length) {
          throw new ActionError('not_found', '图片不存在');
        }
        if (remaining.length > 0 && !remaining.some((img) => img.isPrimary)) {
          remaining[0] = { ...remaining[0], isPrimary: true };
        }
        const updated: Garment = {
          ...current,
          images: remaining,
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        state.garments[idx] = updated;
        return { item: updated, syncVersion: bump() };
      });
    },

    adoptRecommendation: async ({ date, title, scene, itemIds, outfitId, layoutMembers, notes, clientMutationId }) => {
      await delay('adoptRecommendation');
      return remember(`adoptRecommendation:${clientMutationId}`, () => {
        if (state.plans.some((p) => p.date === date && p.status === 'worn')) {
          throw new ActionError('precondition_failed', '当天已有实际穿着，请先取消确认');
        }
        const now = new Date().toISOString();
        const existingPrimary = state.plans.find((p) => p.date === date && p.role === 'primary');
        if (existingPrimary) {
          existingPrimary.role = 'backup';
          existingPrimary.revision += 1;
          existingPrimary.updatedAt = now;
        }
        const created: PlanEntry = {
          id: `plan-${date}-${Date.now().toString(36)}`,
          revision: 1,
          date,
          role: 'primary',
          status: 'planned',
          title,
          scene,
          outfitId,
          itemIds: [...itemIds],
          ...(layoutMembers?.length ? { layoutMembers: layoutMembers.map((m) => ({ ...m })) } : {}),
          ...(notes ? { notes } : {}),
          updatedAt: now,
        };
        state.plans = [created, ...state.plans];
        return { plan: created, syncVersion: bump() };
      });
    },

    markWorn: async ({ date, planId, garmentIds, outfitId, expectedRevision, clientMutationId }) => {
      await delay('markWorn');
      return remember(`markWorn:${clientMutationId}`, () => {
        const now = new Date().toISOString();
        let target = planId ? state.plans.find((p) => p.id === planId) : undefined;
        if (target) {
          if (expectedRevision !== undefined && target.revision !== expectedRevision) {
            throw new ActionError('revision_conflict', '计划已在别处更新，已刷新', clone(target));
          }
          target.status = 'worn';
          target.revision += 1;
          target.updatedAt = now;
        } else {
          target = {
            id: `plan-worn-${date}-${Date.now().toString(36)}`,
            revision: 1,
            date,
            role: 'primary',
            status: 'worn',
            title: '当日穿着',
            outfitId,
            itemIds: garmentIds ? [...garmentIds] : [],
            updatedAt: now,
          };
          state.plans = [target, ...state.plans];
        }
        syncWornDatesForGarments(target.itemIds, date, true);
        return { plan: target, syncVersion: bump() };
      });
    },

    cancelWorn: async ({ date, planId, expectedRevision, clientMutationId }) => {
      await delay('cancelWorn');
      return remember(`cancelWorn:${clientMutationId}`, () => {
        const target = state.plans.find((p) => p.id === planId);
        if (!target) throw new ActionError('not_found', '计划不存在');
        if (target.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '计划已在别处更新，已刷新', clone(target));
        }
        target.status = 'planned';
        target.revision += 1;
        target.updatedAt = new Date().toISOString();
        syncWornDatesForGarments(target.itemIds, date, false);
        return { plan: target, syncVersion: bump() };
      });
    },

    swapBackup: async ({ date, backupPlanId, expectedRevision, clientMutationId }) => {
      await delay('swapBackup');
      return remember(`swapBackup:${clientMutationId}`, () => {
        const now = new Date().toISOString();
        const backup = state.plans.find((p) => p.id === backupPlanId && p.date === date);
        if (!backup) throw new ActionError('not_found', '备选方案不存在');
        if (expectedRevision !== undefined && backup.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '计划已在别处更新，已刷新', clone(backup));
        }
        const currentPrimary = state.plans.find(
          (p) => p.date === date && p.role === 'primary' && p.id !== backup.id,
        );
        if (currentPrimary) {
          currentPrimary.role = 'backup';
          currentPrimary.status = 'planned';
          currentPrimary.revision += 1;
          currentPrimary.updatedAt = now;
        }
        backup.role = 'primary';
        backup.status = 'planned';
        backup.revision += 1;
        backup.updatedAt = now;
        const backups = state.plans.filter(
          (p) => p.date === date && p.role === 'backup' && p.status !== 'skipped',
        );
        return { primary: backup, backups, syncVersion: bump() };
      });
    },

    removePlan: async ({ planId, expectedRevision, clientMutationId }) => {
      await delay('removePlan');
      return remember(`removePlan:${clientMutationId}`, () => {
        const target = state.plans.find((p) => p.id === planId);
        if (!target) throw new ActionError('not_found', '计划不存在');
        if (target.status === 'worn') {
          throw new ActionError('precondition_failed', '请先取消实际穿着，再删除计划');
        }
        if (target.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '计划已在别处更新，已刷新', clone(target));
        }
        state.plans = state.plans.filter((p) => p.id !== planId);
        return { deletedId: planId, syncVersion: bump() };
      });
    },

    togglePackingItem: async ({ tripSlug, itemId, checked, expectedRevision, clientMutationId }) => {
      await delay('togglePackingItem');
      return remember(`togglePackingItem:${clientMutationId}`, () => {
        const idx = state.packingLists.findIndex((l) => l.tripSlug === tripSlug);
        if (idx === -1) throw new ActionError('not_found', '打包清单不存在');
        const list = state.packingLists[idx];
        if (list.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '清单已在别处更新，已刷新', clone(list));
        }
        const itemIdx = list.items.findIndex((i) => i.id === itemId);
        if (itemIdx === -1) throw new ActionError('not_found', '清单项不存在');
        const updatedList: PackingList = {
          ...list,
          revision: list.revision + 1,
          updatedAt: new Date().toISOString(),
          items: list.items.map((item) => (item.id === itemId ? { ...item, checked } : item)),
        };
        state.packingLists[idx] = updatedList;
        return { list: updatedList, syncVersion: bump() };
      });
    },

    updateOutfit: async ({ id, expectedRevision, clientMutationId, patch }) => {
      await delay('updateOutfit');
      return remember(`updateOutfit:${clientMutationId}`, () => {
        const idx = state.outfits.findIndex((o) => o.id === id);
        if (idx === -1) throw new ActionError('not_found', '搭配不存在');
        const current = state.outfits[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '搭配已在别处更新，已刷新', clone(current));
        }
        const updated: SavedOutfit = {
          ...current,
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.scene !== undefined ? { scene: patch.scene.trim() } : {}),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        state.outfits[idx] = updated;
        return { item: updated, syncVersion: bump() };
      });
    },

    deleteOutfit: async ({ id, expectedRevision, clientMutationId }) => {
      await delay('deleteOutfit');
      return remember(`deleteOutfit:${clientMutationId}`, () => {
        const current = state.outfits.find((o) => o.id === id);
        if (!current) throw new ActionError('not_found', '搭配不存在');
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '搭配已在别处更新，已刷新', clone(current));
        }
        state.outfits = state.outfits.filter((o) => o.id !== id);
        return { deletedId: id, syncVersion: bump() };
      });
    },

    updateWishlistItem: async ({ id, expectedRevision, clientMutationId, patch }) => {
      await delay('updateWishlistItem');
      return remember(`updateWishlistItem:${clientMutationId}`, () => {
        const idx = state.wishlist.findIndex((w) => w.id === id);
        if (idx === -1) throw new ActionError('not_found', '种草记录不存在');
        const current = state.wishlist[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        const updated: WishlistItem = {
          ...current,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.category !== undefined ? { category: patch.category } : {}),
          ...(patch.subcategory !== undefined ? { subcategory: patch.subcategory ?? undefined } : {}),
          ...(patch.colors !== undefined ? { colors: clone(patch.colors) } : {}),
          ...(patch.seasons !== undefined ? { seasons: [...patch.seasons] } : {}),
          ...(patch.styles !== undefined ? { styles: [...patch.styles] } : {}),
          ...(patch.temperatureRange !== undefined
            ? { temperatureRange: patch.temperatureRange ?? undefined }
            : {}),
          ...(patch.productColorName !== undefined ? {productColorName:patch.productColorName??undefined}:{}),
          ...(patch.productColorCode !== undefined ? {productColorCode:patch.productColorCode??undefined}:{}),
          ...(patch.material !== undefined ? { material: patch.material ?? undefined } : {}),
          ...(patch.price !== undefined ? { price: patch.price ?? undefined } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes ?? undefined } : {}),
          revision: current.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        state.wishlist[idx] = updated;
        return { item: updated, syncVersion: bump() };
      });
    },

    setWishlistStatus: async ({ id, status, expectedRevision, clientMutationId }) => {
      await delay('setWishlistStatus');
      return remember(`setWishlistStatus:${clientMutationId}`, () => {
        const idx = state.wishlist.findIndex((w) => w.id === id);
        if (idx === -1) throw new ActionError('not_found', '种草记录不存在');
        const current = state.wishlist[idx];
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        const now = new Date().toISOString();
        let createdGarment: Garment | undefined;
        let convertedGarmentId = current.convertedGarmentId;
        if (status === 'purchased' && !convertedGarmentId) {
          const newId = `g-from-${current.id}`;
          createdGarment = {
            id: newId,
            revision: 1,
            name: current.name,
            category: current.category,
            subcategory: current.subcategory,
            colors: clone(current.colors),
            seasons: [...current.seasons],
            styles: [...current.styles],
            temperatureRange: current.temperatureRange ? { ...current.temperatureRange } : undefined,
            material: current.material,
            price: current.price,
            productUrl: current.productUrl,
            notes: current.notes,
            locationId: state.locations[0]?.id ?? 'loc-main',
            status: 'active',
            wornDates: [],
            images: clone(current.images),
            needsReview: true,
            createdAt: now.slice(0, 10),
            updatedAt: now,
          };
          state.garments = [createdGarment, ...state.garments];
          convertedGarmentId = newId;
        }
        const updated: WishlistItem = {
          ...current,
          status,
          convertedGarmentId,
          revision: current.revision + 1,
          updatedAt: now,
        };
        state.wishlist[idx] = updated;
        return { item: updated, createdGarment, syncVersion: bump() };
      });
    },

    deleteWishlistItem: async ({ id, expectedRevision, clientMutationId }) => {
      await delay('deleteWishlistItem');
      return remember(`deleteWishlistItem:${clientMutationId}`, () => {
        const current = state.wishlist.find((w) => w.id === id);
        if (!current) throw new ActionError('not_found', '种草记录不存在');
        if (current.revision !== expectedRevision) {
          throw new ActionError('revision_conflict', '内容已在别处更新，已刷新', clone(current));
        }
        state.wishlist = state.wishlist.filter((w) => w.id !== id);
        return { deletedId: id, syncVersion: bump() };
      });
    },

    saveConnectionToken: async ({ token }) => {
      await delay('saveConnectionToken');
      if (!token.trim()) {
        throw new ActionError('validation', '请输入有效的连接 Token');
      }
      state.connected = true;
      bump();
      return {
        status: {
          mode: 'mock',
          connected: true,
          wardrobeAlias: '本地模拟衣橱',
          scopes: ['wardrobe:read', 'wardrobe:write', 'images:read'],
          syncVersion: state.syncVersion,
          lastSyncedAt: state.updatedAt,
        },
      };
    },
  };
}
