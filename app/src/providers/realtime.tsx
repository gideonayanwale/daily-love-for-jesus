import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { RealtimeProvider, useLiveQuery } from "@neon/realtime-react";
import { createRealtimeClient } from "@neon/realtime/client";
import type { SealedLiveQuery } from "@neon/realtime/client";
import { drizzleParsers } from "@neon/realtime-drizzle/client";
import { useQueryClient } from "@tanstack/react-query";
import { trpc } from "@/providers/trpc";
import { getSupabaseAccessToken, isSupabaseConfigured, supabase } from "@/lib/supabase";
import { useAuth } from "@/hooks/useAuth";

type RealtimeChangeClockRow = { id: string; version: number };
type SealedClockQuery = SealedLiveQuery<RealtimeChangeClockRow>;

const realtimeUrl = (import.meta.env.VITE_NEON_REALTIME_URL ?? "").trim();
let applicationInvalidationTimer: ReturnType<typeof setTimeout> | null = null;

export const neonRealtimeClient = realtimeUrl
  ? createRealtimeClient({
      url: realtimeUrl,
      parsers: { ...drizzleParsers },
    })
  : null;

function invalidateApplicationQueries(queryClient: ReturnType<typeof useQueryClient>) {
  // Many row writes may belong to one transaction/request. Debounce their
  // metadata-only signals into one refetch pass for the active screens.
  if (applicationInvalidationTimer) clearTimeout(applicationInvalidationTimer);
  applicationInvalidationTimer = setTimeout(() => {
    applicationInvalidationTimer = null;
    // Mark both active and inactive caches stale. Active screens refetch
    // immediately; a screen opened later fetches again instead of showing stale data.
    void queryClient.invalidateQueries({
      predicate: (query) => !JSON.stringify(query.queryKey).includes('"realtime"'),
    });
    // Pages that hold state from direct REST/Supabase calls also pull again.
    window.dispatchEvent(new Event("dlfj:database-changed"));
  }, 100);
}

function NeonDatabaseChangeBridge() {
  const queryClient = useQueryClient();
  const utils = trpc.useUtils();
  const sealedClock = trpc.realtime.changeClock.useQuery(undefined, {
    enabled: Boolean(neonRealtimeClient),
    retry: 1,
    refetchOnWindowFocus: true,
  });

  const refreshQuery = useCallback(async () => {
    const refreshed = await utils.realtime.changeClock.fetch();
    if (!refreshed?.query) {
      throw new Error("Neon Realtime change-clock capability could not be renewed.");
    }
    return refreshed.query;
  }, [utils]);

  if (!sealedClock.data?.query) return null;

  return (
    <LiveClockSubscription
      query={sealedClock.data.query}
      refreshQuery={refreshQuery}
      onVersionChange={() => invalidateApplicationQueries(queryClient)}
    />
  );
}

function LiveClockSubscription({
  query,
  refreshQuery,
  onVersionChange,
}: {
  query: SealedClockQuery;
  refreshQuery: () => Promise<SealedClockQuery>;
  onVersionChange: () => void;
}) {
  const { data, status, error } = useLiveQuery<RealtimeChangeClockRow>(query, { refreshQuery });
  const previousVersion = useRef<string | null>(null);

  useEffect(() => {
    const currentVersion = data?.[0]?.version;
    if (currentVersion === undefined || currentVersion === null) return;
    const version = String(currentVersion);
    if (previousVersion.current !== null && previousVersion.current !== version) {
      onVersionChange();
    }
    previousVersion.current = version;
  }, [data, onVersionChange]);

  useEffect(() => {
    if (status === "error" && error) {
      console.error("[realtime] Neon live-query subscription failed:", error.message);
    }
  }, [status, error]);

  return null;
}

function SupabaseDatabaseChangeBridge() {
  const queryClient = useQueryClient();
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let active = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    void (async () => {
      const token = await getSupabaseAccessToken();
      if (!active) return;
      if (token) await supabase.realtime.setAuth(token);

      // This public channel carries only a generic invalidation signal so
      // signed-out Bible and hymn readers receive the same update notifications.
      // Actual content remains behind its existing authenticated/RLS APIs.
      channel = supabase
        .channel("app:database", { config: { private: false } })
        .on("broadcast", { event: "database_changed" }, () => {
          invalidateApplicationQueries(queryClient);
        });

      channel.subscribe((status, error) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("[realtime] Supabase database change channel unavailable:", error?.message ?? status);
        }
      });
    })().catch((error) => {
      console.warn("[realtime] Could not initialize Supabase database subscription:", error);
    });

    return () => {
      active = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [isAuthenticated, queryClient]);

  return null;
}

/** Mount once above the app routes. Neon and Supabase each publish metadata-only
 * invalidations for their public tables; every displayed record is then pulled
 * through its existing API/query with the original authorization rules. */
export function AppRealtimeProvider({ children }: { children: ReactNode }) {
  const content = (
    <>
      <NeonDatabaseChangeBridge />
      <SupabaseDatabaseChangeBridge />
      {children}
    </>
  );

  return neonRealtimeClient
    ? <RealtimeProvider client={neonRealtimeClient}>{content}</RealtimeProvider>
    : content;
}
