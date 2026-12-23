import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { APP_DATA_MODE, dataSource, invalidateAllWardrobeQueries, useSyncPoller } from './data';
import { Settings, WifiOff } from './components/Icons';
import { TodayView } from './components/TodayView';
import { GarmentDetailSheet, WardrobeView } from './components/WardrobeView';
import { OutfitsView, type OutfitSubTab } from './components/OutfitsView';
import { WishlistView } from './components/WishlistView';
import { SettingsSheet } from './components/SettingsSheet';
import {
  AppHeader,
  BottomNav,
  ToastLayer,
  type TabKey,
  type ToastMessage,
} from './components/UiPrimitives';

const TAB_TITLES: Record<TabKey, string> = {
  today: '今日穿搭',
  wardrobe: '我的衣橱',
  outfits: '搭配与计划',
  wishlist: '种草清单',
};

export function App() {
  const qc = useQueryClient();
  const [activeTab, setActiveTab] = useState<TabKey>('today');
  const [selectedGarmentId, setSelectedGarmentId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [outfitSubTab, setOutfitSubTab] = useState<OutfitSubTab | undefined>(undefined);
  const [pendingTripSlug, setPendingTripSlug] = useState<string | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeqRef = useRef(0);

  const pushToast = useCallback(
    (text: string, kind: ToastMessage['kind'] = 'info') => {
      toastSeqRef.current += 1;
      const id = toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-1), { id, kind, text }]);
      if (kind !== 'error') {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, 2800);
      }
    },
    [],
  );

  const clearNonErrorToasts = useCallback(() => {
    setToasts((prev) => prev.filter((item) => item.kind === 'error'));
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleDisconnected = useCallback(() => {
    setDisconnected(true);
  }, []);

  const { syncVersion, lastSyncedAt, recordVersion } = useSyncPoller(
    !disconnected,
    handleDisconnected,
  );

  const locationsQuery = useQuery({
    queryKey: ['locations'],
    enabled: !disconnected,
    queryFn: () => dataSource.listLocations(),
  });

  const handleOpenPacking = useCallback((tripSlug: string) => {
    setOutfitSubTab('packing');
    setPendingTripSlug(tripSlug);
    setActiveTab('outfits');
  }, []);

  if (disconnected) {
    return (
      <div className="app-shell">
        <ToastLayer toasts={toasts} onDismiss={dismissToast} />
        <main className="disconnected-screen">
          <div className="state-card disconnected-card">
            <div className="state-icon">
              <WifiOff size={24} />
            </div>
            <h1 className="state-title">尚未连接衣橱服务器</h1>
            <p className="state-desc">
              {APP_DATA_MODE === 'muse'
                ? '请在设置中录入专用的 Grant Token，空间后端验证通过后即可实时同步。'
                : APP_DATA_MODE === 'dot'
                  ? '请确认已在 Site Secrets 中配置 WARDROBE_GRANT_TOKEN 与 EXPECTED_OAI_USER_ID。'
                  : '当前处于模拟未连接场景，可在设置中查看连接状态。'}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (APP_DATA_MODE === 'dot') {
                  setDisconnected(false);
                  void invalidateAllWardrobeQueries(qc);
                } else {
                  setSettingsOpen(true);
                }
              }}
            >
              <Settings size={16} />
              <span>{APP_DATA_MODE === 'dot' ? '重新检测连接' : '打开设置'}</span>
            </button>
          </div>
        </main>
        <SettingsSheet
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          syncVersion={syncVersion}
          lastSyncedAt={lastSyncedAt}
          onConnected={() => setDisconnected(false)}
          onToast={pushToast}
        />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <ToastLayer toasts={toasts} onDismiss={dismissToast} />

      <AppHeader
        title={TAB_TITLES[activeTab]}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="app-main">
        {activeTab === 'today' ? (
          <TodayView
            onOpenGarment={setSelectedGarmentId}
            onOpenPacking={handleOpenPacking}
            onToast={pushToast}
            onRecordVersion={recordVersion}
            onDisconnected={handleDisconnected}
          />
        ) : null}

        {activeTab === 'wardrobe' ? (
          <WardrobeView
            onOpenGarment={setSelectedGarmentId}
            onToast={pushToast}
            onDisconnected={handleDisconnected}
          />
        ) : null}

        {activeTab === 'outfits' ? (
          <OutfitsView
            initialSubTab={outfitSubTab}
            initialTripSlug={pendingTripSlug}
            onClearInitialTrip={() => setPendingTripSlug(null)}
            onOpenGarment={setSelectedGarmentId}
            onToast={pushToast}
            onRecordVersion={recordVersion}
            onDisconnected={handleDisconnected}
          />
        ) : null}

        {activeTab === 'wishlist' ? (
          <WishlistView
            onOpenGarment={setSelectedGarmentId}
            onToast={pushToast}
            onRecordVersion={recordVersion}
            onDisconnected={handleDisconnected}
          />
        ) : null}
      </main>

      <BottomNav
        active={activeTab}
        onChange={(tab) => {
          setActiveTab(tab);
          if (tab !== 'outfits') setOutfitSubTab(undefined);
        }}
      />

      <GarmentDetailSheet
        garmentId={selectedGarmentId}
        locations={locationsQuery.data?.items ?? []}
        onClose={() => setSelectedGarmentId(null)}
        onToast={pushToast}
        onClearToasts={clearNonErrorToasts}
        onRecordVersion={recordVersion}
        onDisconnected={handleDisconnected}
      />

      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        syncVersion={syncVersion}
        lastSyncedAt={lastSyncedAt}
        onConnected={() => setDisconnected(false)}
        onToast={pushToast}
      />
    </div>
  );
}
