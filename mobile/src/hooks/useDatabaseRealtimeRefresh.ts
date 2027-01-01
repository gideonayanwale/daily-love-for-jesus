import { useEffect, useRef } from "react";
import { subscribeToDatabaseChanges } from "../lib/realtime";

/** Refresh an active screen after a committed database update. */
export function useDatabaseRealtimeRefresh(refresh: () => void | Promise<void>): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => subscribeToDatabaseChanges(() => {
    void Promise.resolve(refreshRef.current()).catch((error) => {
      console.warn("[mobile-realtime] Screen refresh failed:", error);
    });
  }), []);
}
