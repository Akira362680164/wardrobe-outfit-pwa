import { useCallback, useEffect, useRef, useState } from 'react';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import type { DataMode, DataSource } from '../contract';
import { createMockSource } from './mockSource';
import { createRemoteSource } from './remoteSource';

function detectMode(): DataMode {
  if (typeof __APP_DATA_MODE__ !== 'undefined') return __APP_DATA_MODE__;
  const envMode = import.meta.env.VITE_DATA_MODE;
  if (envMode === 'muse' || envMode === 'dot' || envMode === 'mock') return envMode;
  return 'mock';
}

export const APP_DATA_MODE: DataMode = detectMode();
export const APP_RELEASE_VERSION: string =
  typeof __APP_RELEASE_VERSION__ !== 'undefined' ? __APP_RELEASE_VERSION__ : 'v2.2.0';
export const APP_GIT_COMMIT: string =
  typeof __APP_GIT_COMMIT__ !== 'undefined' ? __APP_GIT_COMMIT__ : 'dev';

function createActiveSource(): DataSource {
  if (APP_DATA_MODE === 'muse') {
    return createRemoteSource('muse', './actions');
  }
  if (APP_DATA_MODE === 'dot') {
    return createRemoteSource('dot', '/api/actions');
  }
  const params =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const rawScenario = params.get('scenario');
  const scenario =
    rawScenario === 'empty' || rawScenario === 'disconnected' ? rawScenario : 'normal';
  const failAction = params.get('fail');
  return createMockSource({ scenario, failAction });
}

export const dataSource: DataSource = createActiveSource();

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error && typeof error === 'object' && 'code' in error) {
          const code = (error as { code?: string }).code;
          if (code === 'not_connected' || code === 'not_found' || code === 'validation') {
            return false;
          }
        }
        return failureCount < 1;
      },
    },
  },
});

export function invalidateAllWardrobeQueries(qc: QueryClient): Promise<void[]> {
  return Promise.all([
    qc.invalidateQueries({ queryKey: ['today'] }),
    qc.invalidateQueries({ queryKey: ['garments'] }),
    qc.invalidateQueries({ queryKey: ['garment'] }),
    qc.invalidateQueries({ queryKey: ['locations'] }),
    qc.invalidateQueries({ queryKey: ['outfits'] }),
    qc.invalidateQueries({ queryKey: ['outfit'] }),
    qc.invalidateQueries({ queryKey: ['plans'] }),
    qc.invalidateQueries({ queryKey: ['packing'] }),
    qc.invalidateQueries({ queryKey: ['wishlist'] }),
    qc.invalidateQueries({ queryKey: ['wishlist-item'] }),
    qc.invalidateQueries({ queryKey: ['connection'] }),
  ]);
}

export function useSyncPoller(enabled: boolean, onDisconnected?: () => void) {
  const qc = useQueryClient();
  const versionRef = useRef<number | null>(null);
  const [syncVersion, setSyncVersion] = useState<number | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');

  const checkOnce = useCallback(async () => {
    if (!enabled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    try {
      const res = await dataSource.getSyncVersion();
      const prev = versionRef.current;
      versionRef.current = res.syncVersion;
      setSyncVersion(res.syncVersion);
      setLastSyncedAt(
        new Date(res.updatedAt || Date.now()).toLocaleTimeString('zh-CN', { hour12: false }),
      );
      if (prev !== null && res.syncVersion !== prev) {
        await invalidateAllWardrobeQueries(qc);
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'not_connected') {
        onDisconnected?.();
      }
    }
  }, [enabled, onDisconnected, qc]);

  const recordVersion = useCallback((version: number) => {
    versionRef.current = version;
    setSyncVersion(version);
    setLastSyncedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void checkOnce();
    const timer = window.setInterval(() => {
      void checkOnce();
    }, 5000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void checkOnce();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [checkOnce, enabled]);

  return { syncVersion, lastSyncedAt, checkOnce, recordVersion };
}
