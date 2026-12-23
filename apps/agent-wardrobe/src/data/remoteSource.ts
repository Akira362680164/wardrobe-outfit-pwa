import type { ConnectionStatus, DataSource, DataMode } from '../contract';
import { postAction } from './transport';

export function createRemoteSource(mode: Exclude<DataMode, 'mock'>, endpoint: string): DataSource {
  const call = <T>(action: string, args?: Record<string, unknown>) =>
    postAction<T>(endpoint, action, args ?? {});

  const source: DataSource = {
    mode,
    getSyncVersion: () => call('getSyncVersion'),
    getToday: (args) => call('getToday', args ? { ...args } : {}),
    listGarments: (args) => call('listGarments', args ? { ...args } : {}),
    getGarment: (args) => call('getGarment', { ...args }),
    listLocations: () => call('listLocations'),
    listOutfits: (args) => call('listOutfits', args ? { ...args } : {}),
    getOutfit: (args) => call('getOutfit', { ...args }),
    listPlans: (args) => call('listPlans', { ...args }),
    listPackingLists: () => call('listPackingLists'),
    getPackingList: (args) => call('getPackingList', { ...args }),
    listWishlist: (args) => call('listWishlist', args ? { ...args } : {}),
    getWishlistItem: (args) => call('getWishlistItem', { ...args }),
    getConnectionStatus: () => call<ConnectionStatus>('getConnectionStatus'),

    updateGarment: (args) => call('updateGarment', { ...args }),
    deleteGarment: (args) => call('deleteGarment', { ...args }),
    setPrimaryImage: (args) => call('setPrimaryImage', { ...args }),
    deleteGarmentImage: (args) => call('deleteGarmentImage', { ...args }),
    adoptRecommendation: (args) => call('adoptRecommendation', { ...args }),
    markWorn: (args) => call('markWorn', { ...args }),
    cancelWorn: (args) => call('cancelWorn', { ...args }),
    swapBackup: (args) => call('swapBackup', { ...args }),
    removePlan: (args) => call('removePlan', { ...args }),
    togglePackingItem: (args) => call('togglePackingItem', { ...args }),
    updateOutfit: (args) => call('updateOutfit', { ...args }),
    deleteOutfit: (args) => call('deleteOutfit', { ...args }),
    updateWishlistItem: (args) => call('updateWishlistItem', { ...args }),
    setWishlistStatus: (args) => call('setWishlistStatus', { ...args }),
    deleteWishlistItem: (args) => call('deleteWishlistItem', { ...args }),
  };

  if (mode === 'muse') {
    source.saveConnectionToken = (args) => call('saveConnectionToken', { ...args });
  }

  return source;
}
