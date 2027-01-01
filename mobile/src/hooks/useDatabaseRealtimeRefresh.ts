import { useEffect, useRef } from "react";
import { subscribeToDatabaseChanges } from "../lib/realtime";

/** Refresh an active screen after a committed database update. */
export function useDatabaseRealtimeRefresh(refresh: () => void | Promise<void>): void {
  const refreshRef = useRef(refresh);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  refreshRef.current = refresh;

  useEffect(() => {
    const unsubscribe = subscribeToDatabaseChanges(() => {
      // Collapse multiple triggers from one write batch into one authorized pull.
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void Promise.resolve(refreshRef.current()).catch((error) => {
          console.warn("[mobile-realtime] Screen refresh failed:", error);
        });
      }, 100);
    });

    return () => {
      unsubscribe();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);
}
