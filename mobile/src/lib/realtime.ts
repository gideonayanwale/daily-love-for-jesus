import { DeviceEventEmitter } from "react-native";
import { createRealtimeClient } from "@neon/realtime/client";
import type { SealedLiveQuery } from "@neon/realtime/client";
import { getApiBaseUrl } from "./api-client";
import { getMobileAuthToken, isMobileSupabaseConfigured, supabase } from "./supabase";

const CHANGE_EVENT = "dlfj:database-changed";

interface ChangeClockRow {
  id: string;
  version: string;
}

interface SealedClockResponse {
  query: SealedLiveQuery<ChangeClockRow>;
  url: string;
}

/**
 * One authenticated Neon Realtime subscription for the mobile app.
 * The stream carries only a version counter; screens refetch their own
 * authorized API resources after a committed database change.
 */
export class MobileRealtimeService {
  private static client: ReturnType<typeof createRealtimeClient> | null = null;
  private static subscription: ReturnType<NonNullable<typeof MobileRealtimeService.client>["subscribe"]> | null = null;
  private static authSubscription: { unsubscribe: () => void } | null = null;
  private static connecting: Promise<void> | null = null;
  private static previousVersion: string | null = null;
  private static realtimeUrl: string | null = null;
  private static lifecycle = 0;
  private static supabaseChannel: ReturnType<typeof supabase.channel> | null = null;

  static start(): void {
    if (this.authSubscription) return;

    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      void this.connectSupabaseBroadcast(session?.access_token).catch((error) => {
        console.warn("[mobile-realtime] Could not connect Supabase broadcast:", error);
      });
      if (session?.access_token) {
        void this.connect(session.access_token).catch((error) => {
          console.warn("[mobile-realtime] Could not connect Neon Realtime:", error);
        });
      } else {
        this.disconnectNeon();
      }
    });
    this.authSubscription = data.subscription;

    // Auth state may already be restored before App mounts.
    void getMobileAuthToken().then(async (token) => {
      await this.connectSupabaseBroadcast(token ?? undefined);
      if (token) await this.connect(token);
    }).catch((error) => {
      console.warn("[mobile-realtime] Could not initialize auth:", error);
    });
  }

  static stop(): void {
    this.authSubscription?.unsubscribe();
    this.authSubscription = null;
    this.disconnectNeon();
    if (this.supabaseChannel) void supabase.removeChannel(this.supabaseChannel);
    this.supabaseChannel = null;
  }

  private static disconnectNeon(): void {
    this.subscription?.unsubscribe();
    this.subscription = null;
    this.client?.close();
    this.client = null;
    this.realtimeUrl = null;
    this.previousVersion = null;
    this.lifecycle += 1;
    this.connecting = null;
  }

  private static async connectSupabaseBroadcast(accessToken?: string): Promise<void> {
    if (!isMobileSupabaseConfigured) return;
    if (accessToken) await supabase.realtime.setAuth(accessToken);
    if (this.supabaseChannel) return;

    const channel = supabase
      .channel("app:database", { config: { private: true } })
      .on("broadcast", { event: "database_changed" }, () => {
        // This event is only an invalidation signal. Screens refetch through
        // their existing authenticated APIs; no database row is broadcast.
        DeviceEventEmitter.emit(CHANGE_EVENT, { version: String(Date.now()) });
      });

    this.supabaseChannel = channel;
    channel.subscribe((status, error) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn("[mobile-realtime] Supabase database channel unavailable:", error?.message ?? status);
      }
    });
  }

  private static async fetchSealedClock(accessToken?: string): Promise<SealedClockResponse> {
    const token = accessToken ?? await getMobileAuthToken();
    if (!token) throw new Error("A signed-in session is required for mobile realtime.");

    const response = await fetch(`${getApiBaseUrl()}/api/realtime/change-clock`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok) {
      throw new Error(`Realtime capability request failed (HTTP ${response.status}).`);
    }

    const payload = await response.json() as SealedClockResponse;
    if (!payload?.query?.capability || !payload.url) {
      throw new Error("Realtime capability response was incomplete.");
    }
    return payload;
  }

  private static async connect(accessToken?: string): Promise<void> {
    if (this.subscription) return;
    if (this.connecting) return this.connecting;

    const lifecycle = this.lifecycle;
    this.connecting = (async () => {
      const initial = await this.fetchSealedClock(accessToken);
      if (lifecycle !== this.lifecycle || this.subscription) return;

      if (!this.client || this.realtimeUrl !== initial.url) {
        this.client?.close();
        this.client = createRealtimeClient({ url: initial.url });
        this.realtimeUrl = initial.url;
      }

      const client = this.client;
      if (!client) return;

      const subscription = client.subscribe(initial.query, {
        sealer: {
          seal: async () => {
            const refreshed = await this.fetchSealedClock();
            if (refreshed.url !== this.realtimeUrl) {
              throw new Error("Neon Realtime endpoint changed; reconnect the mobile subscription.");
            }
            return refreshed.query;
          },
        },
      });
      this.subscription = subscription;
      subscription.autoRenew();

      subscription.onChange((snapshot) => {
        if (snapshot.status === "error") {
          console.warn("[mobile-realtime] Live query failed:", snapshot.error?.message);
          return;
        }
        const rawVersion = snapshot.data?.[0]?.version;
        if (rawVersion === undefined || rawVersion === null) return;
        const version = String(rawVersion);
        if (this.previousVersion !== null && this.previousVersion !== version) {
          DeviceEventEmitter.emit(CHANGE_EVENT, { version });
        }
        this.previousVersion = version;
      });
    })().finally(() => {
      if (lifecycle === this.lifecycle) this.connecting = null;
    });

    return this.connecting;
  }
}

export function subscribeToDatabaseChanges(listener: (event: { version: string }) => void) {
  const subscription = DeviceEventEmitter.addListener(CHANGE_EVENT, listener);
  return () => subscription.remove();
}
