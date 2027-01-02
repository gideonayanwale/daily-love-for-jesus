import { useEffect, useRef } from 'react';

/**
 * Refresh data owned by local component state after the shared database
 * invalidation bridge receives a committed-write signal.
 *
 * The callback must refetch through the existing authenticated API/client;
 * the Broadcast payload itself is never treated as application data.
 */
export function useDatabaseRealtimeRefresh(
  refresh: () => void | Promise<void>,
): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    let active = true;
    const handleChange = () => {
      if (!active) return;
      void Promise.resolve(refreshRef.current()).catch((error) => {
        console.warn('[realtime] Component refresh failed:', error);
      });
    };

    window.addEventListener('dlfj:database-changed', handleChange);
    return () => {
      active = false;
      window.removeEventListener('dlfj:database-changed', handleChange);
    };
  }, []);
}
