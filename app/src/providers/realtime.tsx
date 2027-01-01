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

export const neonRealtimeClient = realtimeUrl
  ? createRealtimeClient({
      url: realtimeUrl,
      parsers: { ...drizzleParsers },
    })
  : null;

function invalidateActiveApplicationQueries(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({
    type: "active",
    predicate: (query) => !JSON.stringify(query.queryKey).includes('"realtime"'),
  });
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
      onVersionChange={() => invalidateActiveApplicationQueries(queryClient)}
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

function SupabaseAccountChangeBridge() {
  const queryClient = useQueryClient();
  const { user, isAuthenticated, isSuperAdmin } = useAuth();
  const role = user?.role;
  const isPlatformAdmin = isSuperAdmin || role === "elevated_admin" || role === "admin";

  useEffect(() => {
    if (!isSupabaseConfigured || !isAuthenticated || !user?.id) return;

    let active = true;
    const channels = [
      supabase
        .channel(`user-database:${user.id}`, { config: { private: true } })
        .on("broadcast", { event: "database_changed" }, () => {
          invalidateActiveApplicationQueries(queryClient);
        }),
    ];

    if (isPlatformAdmin) {
      channels.push(
        supabase
          .channel("admin:database", { config: { private: true } })
          .on("broadcast", { event: "database_changed" }, () => {
            invalidateActiveApplicationQueries(queryClient);
          }),
      );
    }

    void (async () => {
      const token = await getSupabaseAccessToken();
      if (!active || !token) return;
      await supabase.realtime.setAuth(token);
      for (const channel of channels) channel.subscribe((status, error) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("[realtime] Supabase account change channel unavailable:", error?.message ?? status);
        }
      });
    })().catch((error) => {
      console.warn("[realtime] Could not initialize Supabase account subscriptions:", error);
    });

    return () => {
      active = false;
      for (const channel of channels) void supabase.removeChannel(channel);
    };
  }, [isAuthenticated, isPlatformAdmin, queryClient, user?.id]);

  return null;
}

/** Mount once above the app routes. Neon carries content/community updates;
 * Supabase private broadcasts cover account-profile changes and admin lists. */
export function AppRealtimeProvider({ children }: { children: ReactNode }) {
  const content = (
    <>
      <NeonDatabaseChangeBridge />
      <SupabaseAccountChangeBridge />
      {children}
    </>
  );

  return neonRealtimeClient
    ? <RealtimeProvider client={neonRealtimeClient}>{content}</RealtimeProvider>
    : content;
}
