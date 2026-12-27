import { createContext, useContext, useId, useLayoutEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { dataSource } from '../data';
import { clearCollageCache } from '../utils/collageSceneCache';
import { clearSceneSchedule } from '../utils/collageSchedule';

export function clearCollageSession() {
  clearSceneSchedule();
  clearCollageCache();
}

export const JOINT_COLLAGE = import.meta.env.VITE_COLLAGE_STRATEGY !== 'legacy';

type Access = { state: 'pending' | 'allowed' | 'restricted'; scope: string };
const Context = createContext<Access>({ state: 'restricted', scope: '' });
export const useCollageAccess = () => useContext(Context);

/**
 * Share the existing read-only connection snapshot with Settings. Never pass
 * account credentials, aliases or real member IDs to DOM state or storage.
 * A new connected session remounts this provider with a fresh opaque scope.
 */
export function CollageScope({ children }: { children: ReactNode }) {
  const scope = useId();
  const connection = useQuery({
    queryKey: ['connection'],
    queryFn: () => dataSource.getConnectionStatus(),
  });
  const status = connection.data;
  const allowed = connection.isSuccess && status?.connected &&
    status.scopes?.includes('wardrobe:read') && status.scopes.includes('images:read');
  const state: Access['state'] = connection.isPending ? 'pending' : allowed ? 'allowed' : 'restricted';
  useLayoutEffect(() => {
    if (state !== 'allowed') clearCollageSession();
    return clearCollageSession;
  }, [scope, state]);
  return <Context.Provider value={{ state, scope }}>{children}</Context.Provider>;
}
